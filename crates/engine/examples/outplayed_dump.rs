//! Shows what Outplayed's library backups say about recent League games,
//! to find which field holds the champion actually played. Reads only.
//!
//!   cargo run -p engine --example outplayed_dump > outplayed-dump.txt

use serde_json::Value;

fn open(v: &Value) -> Value {
    // Strings that hold JSON are opened up.
    match v {
        Value::String(s) if s.trim_start().starts_with(['{', '[']) => serde_json::from_str::<Value>(s).map(|x| open(&x)).unwrap_or_else(|_| v.clone()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, x)| (k.clone(), open(x))).collect()),
        Value::Array(a) => Value::Array(a.iter().map(open).collect()),
        _ => v.clone(),
    }
}

fn sessions(v: &Value, out: &mut Vec<Value>) {
    match v {
        Value::Object(o) => {
            if o.get("medias").is_some() && o.get("info").is_some() {
                out.push(v.clone());
                return;
            }
            o.values().for_each(|x| sessions(x, out));
        }
        Value::Array(a) => a.iter().for_each(|x| sessions(x, out)),
        _ => {}
    }
}

/// Every key mentioning a champion, anywhere inside, with its value.
fn champ_fields(v: &Value, path: &str, out: &mut Vec<String>) {
    match v {
        Value::Object(o) => {
            for (k, x) in o {
                let p = format!("{path}.{k}");
                if k.to_lowercase().contains("champ") && !x.is_object() && !x.is_array() {
                    out.push(format!("{p} = {x}"));
                }
                champ_fields(x, &p, out);
            }
        }
        Value::Array(a) => {
            for (i, x) in a.iter().enumerate().take(3) {
                champ_fields(x, &format!("{path}[{i}]"), out);
            }
        }
        _ => {}
    }
}

fn main() {
    let files = engine::outplayed::backup_files();
    if files.is_empty() {
        println!("No Outplayed backups found.");
        return;
    }
    println!("Backups: {}", engine::outplayed::describe(&files));
    let text = std::fs::read_to_string(&files[0]).expect("read the newest backup");
    let root = open(&serde_json::from_str::<Value>(&text).expect("backup is JSON"));
    let mut all = Vec::new();
    sessions(&root, &mut all);
    let mut lol: Vec<Value> = all.into_iter().filter(|s| s.pointer("/info/gameMode").and_then(Value::as_str) == Some("lol")).collect();
    lol.sort_by_key(|s| std::cmp::Reverse(s.get("startTime").and_then(Value::as_i64).unwrap_or(0)));
    println!("{} League games in the newest backup.\n", lol.len());
    if let Some(first) = lol.first().and_then(Value::as_object) {
        println!("Fields of a game: {}", first.keys().cloned().collect::<Vec<_>>().join(", "));
        if let Some(info) = first.get("info").and_then(Value::as_object) {
            println!("Fields of its info: {}", info.keys().cloned().collect::<Vec<_>>().join(", "));
        }
        if let Some(m) = first.get("medias").and_then(|m| m.get(0)).and_then(Value::as_object) {
            println!("Fields of a clip: {}", m.keys().cloned().collect::<Vec<_>>().join(", "));
        }
    }
    for s in lol.iter().take(15) {
        let start = s.get("startTime").and_then(Value::as_i64).unwrap_or(0) / 1000;
        let i = &s["info"];
        println!(
            "\n--- game starting {} (unix), K/D/A {}/{}/{}, victory {}, clips {}",
            start, i["killCount"], i["deathCount"], i["assistCount"], i["isVictory"], s["medias"].as_array().map_or(0, Vec::len)
        );
        if let Some(name) = s.pointer("/medias/0/path").and_then(Value::as_str) {
            println!("    first clip: {}", name.rsplit('\\').next().unwrap_or(name));
        }
        let mut f = Vec::new();
        champ_fields(s, "", &mut f);
        for line in f {
            println!("    {line}");
        }
        // Small top-level values that might say more (not the clips list).
        if let Some(o) = s.as_object() {
            for (k, v) in o {
                if k != "medias" && k != "info" && !v.is_array() {
                    let t = v.to_string();
                    if t.len() < 160 {
                        println!("    .{k} = {t}");
                    }
                }
            }
        }
    }
}
