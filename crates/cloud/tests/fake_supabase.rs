//! Sign in and upload against a small fake of Supabase's Auth and REST APIs.

use cloud::{Client, Config, Error, Session};
use library::db::{NewMatch, PlayerRow};
use library::Library;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Fake {
    /// (table, id) → row as stored.
    rows: BTreeMap<(String, i64), Value>,
    /// The access token currently accepted, and the refresh token.
    access: String,
    refresh: String,
    refreshes: u32,
    log: Vec<String>,
}

fn reply(status: u16, body: &str) -> (u16, String) {
    (status, body.to_string())
}

fn handle(fake: &mut Fake, method: &str, path: &str, headers: &BTreeMap<String, String>, body: &str) -> (u16, String) {
    fake.log.push(format!("{method} {path}"));
    if headers.get("apikey").map(String::as_str) != Some("anon") {
        return reply(401, r#"{"message":"No API key found in request"}"#);
    }
    let token = |n: u32| json!({ "access_token": format!("access-{n}"), "refresh_token": format!("refresh-{n}"), "expires_in": 3600, "user": { "id": "user-1", "email": "me@example.com" } });
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    match (method, path) {
        ("POST", "/auth/v1/otp") => {
            assert_eq!(v["email"], "me@example.com");
            reply(200, "{}")
        }
        ("POST", "/auth/v1/verify") => {
            if v["token"] != "123456" {
                return reply(403, r#"{"code":403,"error_code":"otp_expired","msg":"Token has expired or is invalid"}"#);
            }
            fake.access = "access-0".into();
            fake.refresh = "refresh-0".into();
            reply(200, &token(0).to_string())
        }
        ("POST", "/auth/v1/token?grant_type=password") => {
            if v["email"] != "me@example.com" || v["password"] != "hunter22" {
                return reply(400, r#"{"code":400,"error_code":"invalid_credentials","msg":"Invalid login credentials"}"#);
            }
            fake.access = "access-0".into();
            fake.refresh = "refresh-0".into();
            reply(200, &token(0).to_string())
        }
        ("POST", "/auth/v1/token?grant_type=refresh_token") => {
            if v["refresh_token"] != fake.refresh.as_str() {
                return reply(400, r#"{"error":"invalid_grant","error_description":"Invalid Refresh Token: Already Used"}"#);
            }
            fake.refreshes += 1;
            fake.access = format!("access-{}", fake.refreshes);
            fake.refresh = format!("refresh-{}", fake.refreshes);
            reply(200, &token(fake.refreshes).to_string())
        }
        _ => {
            if headers.get("authorization") != Some(&format!("Bearer {}", fake.access)) {
                return reply(401, r#"{"message":"JWT expired"}"#);
            }
            if method == "POST" {
                let table = path.strip_prefix("/rest/v1/").unwrap().split('?').next().unwrap().to_string();
                assert!(path.ends_with("?on_conflict=user_id,id"));
                for row in v.as_array().unwrap() {
                    if table == "match_details" && !fake.rows.contains_key(&("matches".into(), row["id"].as_i64().unwrap())) {
                        return reply(409, r#"{"message":"violates foreign key constraint"}"#);
                    }
                    fake.rows.insert((table.clone(), row["id"].as_i64().unwrap()), row.clone());
                }
                reply(201, "")
            } else if method == "DELETE" {
                let list = path.strip_prefix("/rest/v1/matches?id=in.(").unwrap().trim_end_matches(')');
                for id in list.split(',') {
                    let id: i64 = id.parse().unwrap();
                    fake.rows.remove(&("matches".into(), id));
                    fake.rows.remove(&("match_details".into(), id));
                }
                reply(204, "")
            } else {
                reply(404, "{}")
            }
        }
    }
}

/// Serve the fake on a local port; one request per connection.
fn serve() -> (String, Arc<Mutex<Fake>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let fake = Arc::new(Mutex::new(Fake::default()));
    let shared = fake.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            let mut parts = line.split_whitespace();
            let (method, path) = (parts.next().unwrap_or("").to_string(), parts.next().unwrap_or("").to_string());
            let mut headers = BTreeMap::new();
            loop {
                let mut h = String::new();
                reader.read_line(&mut h).unwrap();
                if h.trim().is_empty() {
                    break;
                }
                if let Some((k, v)) = h.split_once(':') {
                    headers.insert(k.trim().to_lowercase(), v.trim().to_string());
                }
            }
            let len: usize = headers.get("content-length").and_then(|l| l.parse().ok()).unwrap_or(0);
            let mut body = vec![0; len];
            reader.read_exact(&mut body).unwrap();
            let (status, out) = handle(&mut shared.lock().unwrap(), &method, &path, &headers, &String::from_utf8_lossy(&body));
            let _ = write!(stream, "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{out}", out.len());
        }
    });
    (url, fake)
}

fn library_with_matches(n: i64) -> Library {
    let mut lib = Library::open_in_memory().unwrap();
    for i in 0..n {
        let id = lib
            .insert_match(&NewMatch { started_at: 1_700_000_000 + i * 3600, champion: "Ahri".into(), game_mode: "CLASSIC".into(), recording_path: Some("C:\\Users\\me\\Videos\\x.mp4".into()) })
            .unwrap();
        lib.set_match_region(id, "EUW").unwrap();
        lib.set_players(
            id,
            &[
                PlayerRow { team: "ORDER".into(), riot_id: "Me#EUW".into(), is_me: true, name: "Me".into(), champion: "Ahri".into(), kills: 5, ..Default::default() },
                PlayerRow { team: "CHAOS".into(), riot_id: "Them#EUW".into(), name: "Them".into(), champion: "Zed".into(), ..Default::default() },
            ],
        )
        .unwrap();
    }
    lib
}

fn run(lib: &mut Library, client: &Client, session: &mut Session, full: bool, now: i64) -> Result<cloud::Report, Error> {
    let mut seen = Vec::new();
    let r = cloud::sync(lib, client, session, full, &|| now, &mut |d, t| seen.push((d, t)), &|| false);
    if let (Ok(_), Some(&(d, t))) = (&r, seen.last()) {
        assert_eq!(d, t, "progress ends at the total");
    }
    r
}

#[test]
fn sign_in_with_password() {
    let (url, _fake) = serve();
    let client = Client::new(Config::new(&url, "anon").unwrap()).unwrap();
    let err = client.sign_in_password("me@example.com", "wrong").unwrap_err();
    assert!(err.to_string().contains("App password"), "{err}");
    let session = client.sign_in_password(" me@example.com ", "hunter22").unwrap();
    assert_eq!((session.user_id.as_str(), session.access_token.as_str()), ("user-1", "access-0"));
}

#[test]
fn sign_in_upload_change_and_delete() {
    let (url, fake) = serve();
    let client = Client::new(Config::new(&url, "anon").unwrap()).unwrap();

    client.send_code("me@example.com").unwrap();
    let err = client.verify("me@example.com", "000000").unwrap_err();
    assert!(err.to_string().contains("Token has expired or is invalid"), "{err}");
    let mut session = client.verify("me@example.com", " 123 456 ").unwrap();
    assert_eq!(session.user_id, "user-1");

    let mut lib = library_with_matches(120);
    cloud::save_session(&lib, &session).unwrap();
    let now = session.expires_at - 3000;

    // First upload: everything, in batches, details after their matches.
    let r = run(&mut lib, &client, &mut session, false, now).unwrap();
    assert_eq!((r.uploaded, r.deleted, r.unchanged), (120, 0, 0));
    {
        let f = fake.lock().unwrap();
        assert_eq!(f.rows.len(), 240);
        assert_eq!(f.log.iter().filter(|l| l.starts_with("POST /rest/v1/matches")).count(), 3);
        let row = &f.rows[&("matches".to_string(), 1)];
        assert_eq!(row["user_id"], "user-1");
        assert_eq!(row["summary"]["champion"], "Ahri");
        assert!(row["summary"]["recording_path"].is_null(), "no local paths online");
        assert_eq!(row["players"].as_array().unwrap().len(), 2);
        assert_eq!(row["summary"]["facts"]["en"][0][0], "Them#EUW", "analytics facts uploaded with the summary");
        let d = &f.rows[&("match_details".to_string(), 1)]["details"];
        assert_eq!(d["opgg"]["players"][0], "https://www.op.gg/summoners/euw/Me-EUW");
        assert!(d["match"]["recording_path"].is_null());
    }

    // Nothing changed: nothing sent.
    let r = run(&mut lib, &client, &mut session, false, now).unwrap();
    assert_eq!((r.uploaded, r.unchanged), (0, 120));
    assert_eq!(r.describe(), "Up to date");

    // A change, a deletion, and a token about to run out.
    lib.set_match_result(5, "win").unwrap();
    lib.delete_match(7).unwrap();
    session.expires_at = now + 60;
    let r = run(&mut lib, &client, &mut session, false, now).unwrap();
    assert_eq!((r.uploaded, r.deleted, r.unchanged), (1, 1, 118));
    assert_eq!(session.access_token, "access-1", "refreshed before sending");
    assert_eq!(cloud::load_session(&lib).unwrap(), session, "new refresh token stored at once");
    {
        let f = fake.lock().unwrap();
        assert_eq!(f.rows[&("matches".to_string(), 5)]["summary"]["result"], "win");
        assert!(!f.rows.contains_key(&("matches".to_string(), 7)));
        assert!(!f.rows.contains_key(&("match_details".to_string(), 7)));
    }

    // Upload everything again on request.
    let r = run(&mut lib, &client, &mut session, true, now).unwrap();
    assert_eq!(r.uploaded, 119);

    // A used-up refresh token means signed out (checked when there is something to send).
    lib.set_match_result(6, "loss").unwrap();
    let mut stale = session.clone();
    stale.refresh_token = "refresh-0".into();
    stale.expires_at = 0;
    assert!(matches!(run(&mut lib, &client, &mut stale, false, 1), Err(Error::SignedOut)));

    // Signing out forgets what was uploaded.
    cloud::sign_out(&lib).unwrap();
    assert!(cloud::load_session(&lib).is_none());
    assert!(lib.cloud_synced().unwrap().is_empty());
}
