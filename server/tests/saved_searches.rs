//! Saved searches (SRCH-12): named searches of the criteria and databases a
//! user chose, kept per user, unique by name, without their criteria ever
//! reaching the audit log.

mod common;

use common::TestServer;
use serde_json::{Value, json};

#[test]
fn saved_searches_are_kept_per_user_and_validated() {
    let s = TestServer::start();
    let admin = s.admin();
    let alice = s.user(&admin, "alice");
    let bob = s.user(&admin, "bob");
    let db = alice.create_db("Mine", "private");

    assert_eq!(alice.get("/api/searches").ok().json(), json!([]));
    assert_eq!(s.client().get("/api/searches").status, 401);

    // Refused shapes.
    let bad = [
        json!({ "name": "", "query": { "query": {}, "databases": [db], "all": false } }),
        json!({ "name": "x", "query": { "query": {}, "databases": [], "all": false } }),
        json!({ "name": "x", "query": { "query": {}, "databases": [db], "all": true } }),
        json!({ "name": "x", "query": { "query": {}, "databases": ["../etc"], "all": false } }),
        json!({ "name": "x", "query": { "query": { "text": "a".repeat(20_000) }, "databases": [db], "all": false } }),
    ];
    for body in &bad {
        let r = alice.post("/api/searches", body.clone());
        assert_eq!(r.status, 400, "{body}: {}", r.body);
    }

    // Saved in canonical form: no paging, databases deduplicated.
    let r = alice.post(
        "/api/searches",
        json!({
            "name": "  Carlsen white  ",
            "query": {
                "query": {
                    "white": "Carlsen",
                    "sort": "date",
                    "desc": true,
                    "eloMin": 2700,
                    "offset": 40,
                    "limit": 10
                },
                "databases": [db, db],
                "all": false
            }
        }),
    );
    assert_eq!(r.status, 201, "{}", r.body);
    let saved = r.json();
    let id = saved["id"].as_i64().unwrap();
    assert_eq!(saved["name"], "Carlsen white");
    assert_eq!(saved["query"]["databases"], json!([db]));
    assert_eq!(saved["query"]["all"], false);
    assert_eq!(saved["query"]["query"]["white"], "Carlsen");
    assert_eq!(saved["query"]["query"]["sort"], "date");
    assert_eq!(saved["query"]["query"]["desc"], true);
    assert_eq!(saved["query"]["query"]["offset"], 0);
    assert_eq!(saved["query"]["query"]["limit"], Value::Null);
    assert!(saved["query"]["query"]["ecoFrom"].is_string(), "{saved}");
    assert!(saved["createdAt"].as_i64().is_some());

    // Unique names per user, in any case; another user may reuse a name.
    let dup = alice.post(
        "/api/searches",
        json!({ "name": "carlsen WHITE", "query": { "query": {}, "databases": [db], "all": false } }),
    );
    assert_eq!((dup.status, dup.code().as_str()), (409, "conflict"));
    let all = bob.post(
        "/api/searches",
        json!({ "name": "carlsen white", "query": { "query": { "result": "draw" }, "all": true } }),
    );
    assert_eq!(all.status, 201, "{}", all.body);
    let bob_saved = all.json();
    assert_eq!(bob_saved["query"]["all"], true);
    assert_eq!(bob.get("/api/searches").ok().json().as_array().unwrap().len(), 1);
    let list = alice.get("/api/searches").ok().json();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["id"], id);

    // Only the owner sees and deletes one.
    let other_id = bob_saved["id"].as_i64().unwrap();
    assert_eq!(bob.delete(&format!("/api/searches/{id}")).status, 404);
    assert_eq!(bob.delete("/api/searches/not-a-number").status, 404);
    assert_eq!(alice.get("/api/searches").ok().json().as_array().unwrap().len(), 1);
    assert_eq!(alice.delete(&format!("/api/searches/{id}")).status, 204);
    assert_eq!(alice.delete(&format!("/api/searches/{id}")).status, 404);
    assert_eq!(alice.get("/api/searches").ok().json(), json!([]));
    assert_eq!(bob.get("/api/searches").ok().json()[0]["id"], other_id);

    // The audit log never holds search criteria.
    let audit = admin.get("/api/admin/audit?limit=500").ok().body;
    assert!(!audit.contains("Carlsen"), "{audit}");
    assert!(!audit.contains("carlsen"), "{audit}");

    // Saved searches survive a restart.
    let alice_id = bob_saved["id"].as_i64().unwrap();
    let s = s.restart();
    let mut again = s.client();
    again.login("bob", common::PASSWORD).ok();
    let kept = again.get("/api/searches").ok().json();
    assert_eq!(kept.as_array().unwrap().len(), 1);
    assert_eq!(kept[0]["id"], alice_id);
}
