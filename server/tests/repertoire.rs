//! Personal repertoire lines (OPEN-05): kept per user, validated as legal
//! moves from their starting position, owner-only deletion, and kept across
//! restarts.

mod common;

use common::TestServer;
use serde_json::json;

#[test]
fn repertoire_lines_are_per_user_validated_and_kept() {
    let s = TestServer::start();
    let admin = s.admin();
    let alice = s.user(&admin, "alice");
    let bob = s.user(&admin, "bob");

    assert_eq!(alice.get("/api/repertoire").ok().json(), json!([]));
    assert_eq!(s.client().get("/api/repertoire").status, 401);

    let white_line = json!({
        "name": "  Italian  ",
        "color": "white",
        "moves": ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"]
    });
    let r = alice.post("/api/repertoire", white_line);
    assert_eq!(r.status, 201, "{}", r.body);
    let saved = r.json();
    let id = saved["id"].as_i64().unwrap();
    assert_eq!(saved["name"], "Italian");
    assert_eq!(saved["color"], "white");
    assert_eq!(saved["startFen"], serde_json::Value::Null);
    assert_eq!(saved["moves"], json!(["e2e4", "e7e5", "g1f3", "b8c6", "f1c4"]));
    assert!(saved["createdAt"].as_i64().is_some());

    // Bad lines are refused before anything is saved.
    let bad = [
        json!({ "name": "x", "color": "white", "moves": [] }),
        json!({ "name": "", "color": "white", "moves": ["e2e4"] }),
        json!({ "name": "x", "color": "purple", "moves": ["e2e4"] }),
        json!({ "name": "x", "color": "white", "moves": ["e2e5"] }),
        json!({ "name": "x", "color": "black", "moves": ["e2e4"] }),
        json!({ "name": "x", "color": "white", "startFen": "nonsense", "moves": ["e2e4"] }),
    ];
    for body in &bad {
        let r = alice.post("/api/repertoire", body.clone());
        assert_eq!(r.status, 400, "{body}: {}", r.body);
    }

    // A line from a custom FEN: Black to move, Black's line.
    let black_fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    let r = bob.post(
        "/api/repertoire",
        json!({
            "name": "Sicilian",
            "color": "black",
            "startFen": black_fen,
            "moves": ["c7c5", "g1f3", "d7d6"]
        }),
    );
    assert_eq!(r.status, 201, "{}", r.body);
    let bobs = r.json();
    let bobs_id = bobs["id"].as_i64().unwrap();
    assert_eq!(bobs["startFen"], black_fen);
    assert_eq!(bobs["color"], "black");

    // Each sees only their own lines.
    assert_eq!(alice.get("/api/repertoire").ok().json()[0]["id"], id);
    assert_eq!(alice.get("/api/repertoire").ok().json().as_array().unwrap().len(), 1);
    assert_eq!(bob.get("/api/repertoire").ok().json()[0]["id"], bobs_id);

    // Only the owner deletes.
    assert_eq!(bob.delete(&format!("/api/repertoire/{id}")).status, 404);
    assert_eq!(bob.delete("/api/repertoire/not-a-number").status, 404);
    assert_eq!(alice.delete(&format!("/api/repertoire/{id}")).status, 204);
    assert_eq!(alice.delete(&format!("/api/repertoire/{id}")).status, 404);
    assert_eq!(alice.get("/api/repertoire").ok().json(), json!([]));

    // Lines survive a restart.
    let s = s.restart();
    let mut again = s.client();
    again.login("bob", common::PASSWORD).ok();
    let kept = again.get("/api/repertoire").ok().json();
    assert_eq!(kept.as_array().unwrap().len(), 1);
    assert_eq!(kept[0]["id"], bobs_id);
    assert_eq!(kept[0]["name"], "Sicilian");
}
