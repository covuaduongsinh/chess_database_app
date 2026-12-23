//! Saving games over the API (DB-01): adding games from a PGN and replacing
//! one, as jobs holding the database's writer slot, under access, quota and
//! id epoch checks, bringing the position index up to date.

mod common;

use common::{TestServer, many_games};
use serde_json::{Value, json};

fn total(c: &common::Client, db: &str, params: &str) -> u64 {
    c.get(&format!("/api/databases/{db}/games?{params}")).ok().json()["total"].as_u64().unwrap()
}

fn wait_done(c: &common::Client, r: &common::Res) -> Value {
    assert_eq!(r.status, 202, "{}", r.body);
    let job = r.json()["job"].as_u64().unwrap();
    let done = c.wait_job(job);
    assert_eq!(done["state"], "done", "{done}");
    done
}

#[test]
fn games_are_added_and_replaced_as_jobs_and_indexed() {
    let s = TestServer::start();
    let admin = s.admin();
    let alice = s.user(&admin, "alice");
    let db = alice.create_db("Mine", "private");
    let games = format!("/api/databases/{db}/games");

    // Adding one game: a job, and the id it takes.
    let pgn = "[Event \"Club\"]\n[White \"Alice\"]\n[Black \"Bob\"]\n[Result \"*\"]\n\n\
               1. e4 {a good move [%cal Gg1f3,Rd1d8] [%csl Ge4]} e5 (1... c5 2. Nf3) 2. Nf3 $1 *\n";
    let r = alice.post(&games, json!({ "pgn": pgn }));
    let started = r.json();
    assert_eq!(started["game"], 0);
    assert_eq!(started["count"], 1);
    wait_done(&alice, &r);
    assert_eq!(total(&alice, &db, ""), 1);

    let g: Value = alice.get(&format!("{games}/0")).ok().json();
    assert_eq!(g["headers"]["white"], "Alice");
    assert_eq!(g["headers"]["event"], "Club");
    let moves = g["notation"]["moves"].as_array().unwrap();
    assert_eq!(moves.len(), 3);
    assert_eq!(moves[0]["san"], "e4");
    assert_eq!(moves[0]["commentAfter"], "a good move");
    assert_eq!(
        moves[0]["shapes"],
        json!([
            { "orig": "g1", "dest": "f3", "brush": "green" },
            { "orig": "d1", "dest": "d8", "brush": "red" },
            { "orig": "e4", "brush": "green" },
        ])
    );
    assert_eq!(moves[1]["san"], "e5");
    assert_eq!(moves[1]["variations"][0][0]["san"], "c5");
    assert_eq!(moves[2]["nags"][0], 1);
    assert!(g["pgn"].as_str().unwrap().contains("(1... c5 2. Nf3)"), "{}", g["pgn"]);

    // The position index caught up with the new game.
    let after_e4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR%20b%20KQkq%20-%200%201";
    let tree: Value = alice.get(&format!("/api/databases/{db}/tree?fen={after_e4}")).ok().json();
    assert_eq!(tree["indexed"], true);
    assert_eq!(tree["total"]["games"], 1, "{tree}");
    let e5 = tree["moves"].as_array().unwrap().iter().find(|m| m["row"]["san"] == "e5").unwrap();
    assert_eq!(e5["row"]["games"], 1);

    // Adding several games at once; their ids follow.
    let r = alice.post(&games, json!({ "pgn": String::from_utf8(many_games(3)).unwrap() }));
    let started = r.json();
    assert_eq!((started["game"].as_u64(), started["count"].as_u64()), (Some(1), Some(3)));
    wait_done(&alice, &r);
    assert_eq!(total(&alice, &db, ""), 4);
    let row1: Value = alice.get(&format!("{games}/1")).ok().json();
    assert_eq!(row1["headers"]["white"], "White 0");
    let row3: Value = alice.get(&format!("{games}/3")).ok().json();
    assert_eq!(row3["headers"]["white"], "White 2");
    assert!(alice.get(&format!("{games}/4")).status == 404);

    // Replacing a game keeps its id and changes its headers and moves.
    let replaced = "[White \"New name\"]\n[Black \"Other\"]\n[Result \"1-0\"]\n\n1. d4 d5 2. c4 1-0\n";
    let r = alice.put(&format!("{games}/1"), json!({ "pgn": replaced }));
    let started = r.json();
    assert_eq!((started["game"].as_u64(), started["count"].as_u64()), (Some(1), Some(1)));
    wait_done(&alice, &r);
    let moved: Value = alice.get(&format!("{games}/1")).ok().json();
    assert_eq!(moved["id"], 1);
    assert_eq!(moved["headers"]["white"], "New name");
    assert_eq!(moved["headers"]["result"], "1-0");
    assert_eq!(moved["notation"]["moves"].as_array().unwrap().len(), 3);
    assert_eq!(total(&alice, &db, ""), 4);
    // The replaced game's old moves are gone from the position index: only
    // game 0 and the last two generated games still reach after e4.
    let tree: Value = alice.get(&format!("/api/databases/{db}/tree?fen={after_e4}")).ok().json();
    assert_eq!(tree["total"]["games"], 3, "{tree}");

    // A replaced game keeps its deleted mark.
    alice.post(&format!("/api/databases/{db}/deleted"), json!({ "games": [2], "deleted": true })).ok();
    let r = alice.put(&format!("{games}/2"), json!({ "pgn": replaced }));
    wait_done(&alice, &r);
    let only: Value = alice.get(&format!("{games}?deleted=only")).ok().json();
    assert_eq!(only["total"], 1);
    assert_eq!(only["rows"][0]["id"], 2);
    assert_eq!(only["rows"][0]["white"], "New name");

    // Nothing is saved for a bad request.
    for (path, body) in [
        (games.clone(), json!({})),
        (games.clone(), json!({ "pgn": "  " })),
        (games.clone(), json!({ "pgn": "1. e4 e5 2. Ke3 *" })),
        (games.clone(), json!({ "pgn": "not a game" })),
        (games.clone(), json!({ "pgn": replaced, "nonsense": 1 })),
        (format!("{games}/1"), json!({ "pgn": "[White \"A\"]\n\n1. e4 *\n\n[White \"B\"]\n\n1. d4 e5 *" })),
    ] {
        let r = if path == games { alice.post(&path, body) } else { alice.put(&path, body) };
        assert_eq!(r.status, 400, "{path}: {}", r.body);
    }
    assert_eq!(alice.get(&format!("{games}/99")).status, 404);
    assert_eq!(alice.put(&format!("{games}/99"), json!({ "pgn": replaced })).status, 404);
    assert_eq!(alice.put(&format!("{games}/nope"), json!({ "pgn": replaced })).status, 404);
    assert_eq!(total(&alice, &db, ""), 3);
}

#[test]
fn saving_takes_write_access_and_checks_the_epoch_and_quota() {
    let s = TestServer::start();
    let admin = s.admin();
    let alice = s.user(&admin, "alice");
    let bob = s.user(&admin, "bob");
    let carol = s.user(&admin, "carol");
    let db = alice.create_db("Team", "shared");
    alice.import_fixture(&db, "reference.pgn");
    let games = format!("/api/databases/{db}/games");
    let replaced = "[White \"W\"]\n[Black \"B\"]\n[Result \"*\"]\n\n1. e4 *\n";

    // Private: nobody else sees the database or its routes.
    assert_eq!(bob.get(&format!("/api/databases/{db}")).status, 404);
    assert_eq!(bob.post(&games, json!({ "pgn": replaced })).status, 404);
    assert_eq!(bob.put(&format!("{games}/0"), json!({ "pgn": replaced })).status, 404);
    let admin_r = admin.post(&games, json!({ "pgn": replaced }));
    assert_eq!((admin_r.status, admin_r.code().as_str()), (404, "notFound"));
    alice.patch(&format!("/api/databases/{db}"), json!({ "visibility": "shared" })).ok();

    // Shared with read: read only.
    alice.put(&format!("/api/databases/{db}/shares/bob"), json!({ "access": "read" })).ok();
    assert_eq!(bob.get(&games).status, 200);
    for r in [
        bob.post(&games, json!({ "pgn": replaced })),
        bob.put(&format!("{games}/0"), json!({ "pgn": replaced })),
    ] {
        assert_eq!(r.status, 403, "{}", r.body);
    }
    // With write: both.
    alice.put(&format!("/api/databases/{db}/shares/bob"), json!({ "access": "write" })).ok();
    let r = bob.post(&games, json!({ "pgn": replaced }));
    assert_eq!(r.json()["game"], 56);
    wait_done(&bob, &r);
    let r = bob.put(&format!("{games}/0"), json!({ "pgn": replaced }));
    wait_done(&bob, &r);
    assert_eq!(total(&alice, &db, ""), 57);

    // Stale ids: a compaction renumbers the games (it bumps the epoch).
    let epoch = alice.get(&format!("/api/databases/{db}")).ok().json()["idEpoch"].as_u64().unwrap();
    let compact = alice.post(&format!("/api/databases/{db}/compact"), json!({})).ok().json();
    let done = alice.wait_job(compact["job"].as_u64().unwrap());
    assert_eq!(done["state"], "done", "{done}");
    let stale = json!({ "pgn": replaced, "idEpoch": epoch });
    for r in [alice.post(&games, stale.clone()), alice.put(&format!("{games}/0"), stale)] {
        assert_eq!((r.status, r.code().as_str()), (409, "staleIds"), "{}", r.body);
    }
    // The current epoch works.
    let now = alice.get(&format!("/api/databases/{db}")).ok().json()["idEpoch"].as_u64().unwrap();
    wait_done(&alice, &alice.post(&games, json!({ "pgn": replaced, "idEpoch": now })));

    // A database at its quota takes no save (507).
    let id = alice.get(&format!("/api/databases/{db}")).ok().json()["id"].as_str().unwrap().to_owned();
    admin.patch(&format!("/api/admin/databases/{id}"), json!({ "quotaBytes": 1 })).ok();
    let epoch = now;
    let r = carol.post(&games, json!({ "pgn": replaced }));
    assert_eq!((r.status, r.code().as_str()), (404, "notFound"), "still not shared with carol");
    let r = alice.put(&format!("{games}/0"), json!({ "pgn": replaced, "idEpoch": epoch }));
    assert_eq!((r.status, r.code().as_str()), (507, "quotaExceeded"), "{}", r.body);
}
