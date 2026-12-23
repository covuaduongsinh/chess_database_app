//! Searching several databases at once (SRCH-13): `GET /api/search` with
//! `db=` for each database (or `all=true` for every one the caller may
//! read) and the games route's criteria, sort and paging. Each database's
//! list is made and cached as its own game list is (`listing`), in true
//! sort order even while a write job adds games to it (its own list then
//! puts the games added since its sort order was built last; merging
//! can't), then they are merged in the sort order (`chess_db::merge_page`)
//! without copying.

use std::sync::Arc;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, RawQuery, State};
use axum::http::StatusCode;
use chess_db::{CrossSource, merge_page, merged_total};

use crate::access::{access, require};
use crate::auth::Auth;
use crate::error::{ApiError, ApiResult};
use crate::listing::{GameList, ListFor, Listing, compacted_since, listing, renumbered};
use crate::pool::OpenDb;
use crate::routes::{check_name, json_body};
use crate::secret;
use crate::store::{DbMeta, SavedSearchRow, User};
use crate::wire::{
    Access, GameRowDto, GamesQuery, SavedSearchDto, SavedSearchQuery, SavedSearchRequest, SearchAnswer,
    SearchDatabaseDto, SearchPage, SearchRowDto,
};
use crate::{AppState, blocking};

/// Databases searched at once at most.
pub const MAX_DATABASES: usize = 64;

/// A saved search's query, as JSON, at most this many bytes.
pub const MAX_SAVED_QUERY_BYTES: usize = 16 * 1024;

/// The `db=` values, `all=`, and the rest of the query (the games route's).
/// Query pairs, as given.
type Pairs = Vec<(String, String)>;

fn split(raw: &str) -> ApiResult<(Vec<String>, bool, Pairs)> {
    let pairs: Pairs =
        serde_urlencoded::from_str(raw).map_err(|e| ApiError::bad_request(format!("Bad query: {e}")))?;
    let mut dbs = Vec::new();
    let mut all = false;
    let mut rest = Vec::new();
    for (k, v) in pairs {
        match k.as_str() {
            "db" => {
                if !dbs.contains(&v) {
                    dbs.push(v);
                }
            }
            "all" => all = matches!(v.as_str(), "true" | "1"),
            _ => rest.push((k, v)),
        }
    }
    Ok((dbs, all, rest))
}

fn games_query(rest: &[(String, String)]) -> ApiResult<GamesQuery> {
    let rest = serde_urlencoded::to_string(rest).map_err(ApiError::internal)?;
    serde_urlencoded::from_str(&rest).map_err(|e| ApiError::bad_request(format!("Bad query: {e}")))
}

/// `GET /api/search?db=A&db=B&white=carlsen&sort=date&desc=true`: a page of
/// the games of A and B together. Naming a database the caller may not read
/// answers 404, as every route does for it; `all=true` searches every
/// database they may read.
pub async fn search(
    State(state): State<Arc<AppState>>,
    auth: Auth,
    RawQuery(raw): RawQuery,
) -> ApiResult<Json<SearchAnswer>> {
    blocking(move || {
        let (ids, all, rest) = split(raw.as_deref().unwrap_or(""))?;
        // Access first, before looking at anything else of the request.
        let mut metas: Vec<DbMeta> = Vec::with_capacity(ids.len());
        for id in &ids {
            metas.push(require(&state.store, &auth.user, id, Access::Read)?.0);
        }
        let q = games_query(&rest)?;
        if all {
            if !ids.is_empty() {
                return Err(ApiError::bad_request("Give either db= or all=true, not both"));
            }
            metas = state
                .store
                .databases_for(auth.user.id)?
                .into_iter()
                .filter(|(meta, share)| access(&auth.user, meta, *share).is_some())
                .map(|(meta, _)| meta)
                .collect();
        } else if metas.is_empty() {
            return Err(ApiError::bad_request("Name the databases to search (db=ID, repeated), or all=true"));
        }
        if metas.len() > MAX_DATABASES {
            return Err(ApiError::bad_request(format!(
                "Search at most {MAX_DATABASES} databases at once: name them with db="
            )));
        }
        let opens: Vec<Arc<OpenDb>> = metas.iter().map(|m| state.open_db(&m.id)).collect::<ApiResult<_>>()?;
        // Made again once if a compaction renumbered a database's games meanwhile.
        for _ in 0..2 {
            if let Some(answer) = page_of(&state, &auth.user, &metas, &opens, &q)? {
                return Ok(Json(answer));
            }
        }
        Err(renumbered())
    })
    .await
}

/// The page `q` asks for of the databases' games together; None when a
/// compaction came meanwhile (the ids changed). Blocking.
fn page_of(
    state: &Arc<AppState>,
    user: &User,
    metas: &[DbMeta],
    opens: &[Arc<OpenDb>],
    q: &GamesQuery,
) -> ApiResult<Option<SearchAnswer>> {
    // Each database's list on a thread of its own: the first page takes
    // about as long as the slowest database's. Each in true sort order
    // (`ListFor::Merge`), as merging needs.
    let lists: Vec<ApiResult<Listing>> = std::thread::scope(|scope| {
        let handles: Vec<_> = metas
            .iter()
            .zip(opens)
            .map(|(meta, open)| scope.spawn(move || listing(state, open, meta, user, q, ListFor::Merge)))
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().unwrap_or_else(|_| Err(ApiError::internal("a search panicked"))))
            .collect()
    });
    let mut ready: Vec<GameList> = Vec::with_capacity(lists.len());
    for (meta, list) in metas.iter().zip(lists) {
        match list? {
            Listing::Ready(list) => ready.push(list),
            Listing::Job(job) => return Ok(Some(SearchAnswer::Job { job, database: meta.id.clone() })),
        }
    }
    let moved = || opens.iter().zip(&ready).any(|(open, list)| compacted_since(&open.lock(), list));
    let sources: Vec<CrossSource<'_>> =
        opens.iter().zip(&ready).map(|(open, list)| CrossSource { db: &open.db, ids: &list.ids }).collect();
    // A list made across a compaction may hold ids past the end: a
    // compaction is checked for before its error is.
    let page = match merge_page(&sources, q.sort_spec(), u64::from(q.offset), q.page_limit() as usize) {
        Ok(page) => page,
        Err(_) if moved() => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let mut rows = Vec::with_capacity(page.len());
    for (s, id) in page {
        let db = opens[s].lock();
        if compacted_since(&db, &ready[s]) {
            return Ok(None);
        }
        rows.push(SearchRowDto {
            database: metas[s].id.clone(),
            database_name: metas[s].name.clone(),
            row: GameRowDto::from(db.row(id)?),
        });
    }
    if moved() {
        return Ok(None);
    }
    let databases = metas
        .iter()
        .zip(&ready)
        .map(|(m, list)| SearchDatabaseDto {
            id: m.id.clone(),
            name: m.name.clone(),
            total: list.len() as u32,
        })
        .collect();
    Ok(Some(SearchAnswer::Ready(SearchPage {
        total: merged_total(&sources),
        offset: q.offset,
        databases,
        rows,
    })))
}

/// Checks a saved search's query and puts it in canonical form: no paging,
/// databases deduplicated and well-formed, either `all` or named ones.
fn check_saved_query(mut q: SavedSearchQuery) -> ApiResult<SavedSearchQuery> {
    q.query.offset = 0;
    q.query.limit = None;
    if q.all {
        if !q.databases.is_empty() {
            return Err(ApiError::bad_request(
                "A saved search searches either databases or all=true, not both",
            ));
        }
    } else {
        if q.databases.is_empty() {
            return Err(ApiError::bad_request("A saved search names the databases to search, or all=true"));
        }
        let mut unique = Vec::with_capacity(q.databases.len());
        for id in &q.databases {
            if !secret::is_db_id(id) {
                return Err(ApiError::bad_request("Not a database id"));
            }
            if !unique.contains(id) {
                unique.push(id.clone());
            }
        }
        if unique.len() > MAX_DATABASES {
            return Err(ApiError::bad_request(format!(
                "A saved search covers at most {MAX_DATABASES} databases"
            )));
        }
        q.databases = unique;
    }
    Ok(q)
}

fn saved_dto(row: SavedSearchRow) -> ApiResult<SavedSearchDto> {
    let query: SavedSearchQuery = serde_json::from_str(&row.query).map_err(ApiError::internal)?;
    Ok(SavedSearchDto { id: row.id, name: row.name, query, created_at: row.created_at })
}

/// `GET /api/searches`: the caller's saved searches (SRCH-12), by name.
pub async fn saved_searches(
    State(state): State<Arc<AppState>>,
    auth: Auth,
) -> ApiResult<Json<Vec<SavedSearchDto>>> {
    let rows = blocking(move || state.store.saved_searches(auth.user.id)).await?;
    let list = rows.into_iter().map(saved_dto).collect::<ApiResult<Vec<_>>>()?;
    Ok(Json(list))
}

/// `POST /api/searches` `{name, query}`: saves a search for the caller;
/// 409 when the name is taken (in any case). The criteria are never
/// written to the audit log.
pub async fn save_search(
    State(state): State<Arc<AppState>>,
    auth: Auth,
    body: Bytes,
) -> ApiResult<(StatusCode, Json<SavedSearchDto>)> {
    let req: SavedSearchRequest = json_body(&body)?;
    let name = check_name(&req.name)?;
    let query = check_saved_query(req.query)?;
    let json = serde_json::to_string(&query).map_err(ApiError::internal)?;
    if json.len() > MAX_SAVED_QUERY_BYTES {
        return Err(ApiError::bad_request("The search is too large to save"));
    }
    let row = blocking(move || state.store.save_search(auth.user.id, &name, &json)).await?;
    Ok((StatusCode::CREATED, Json(saved_dto(row)?)))
}

/// `DELETE /api/searches/{id}`: forgets one of the caller's saved searches.
pub async fn delete_saved_search(
    State(state): State<Arc<AppState>>,
    auth: Auth,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let id: i64 = id.parse().map_err(|_| ApiError::not_found())?;
    let deleted = blocking(move || state.store.delete_saved_search(auth.user.id, id)).await?;
    if deleted { Ok(StatusCode::NO_CONTENT) } else { Err(ApiError::not_found()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_queries_are_checked_and_canonical() {
        let id = "0123456789abcdef0123456789abcdef";
        let q = SavedSearchQuery {
            query: GamesQuery { offset: 30, limit: Some(25), white: "Carlsen".into(), ..Default::default() },
            databases: vec![id.into(), id.into()],
            all: false,
        };
        let q = check_saved_query(q).unwrap();
        assert_eq!((q.query.offset, q.query.limit), (0, None));
        assert_eq!(q.query.white, "Carlsen");
        assert_eq!(q.databases, [id.to_owned()]);
        assert!(check_saved_query(SavedSearchQuery { all: true, ..Default::default() }).is_ok());
        assert!(
            check_saved_query(SavedSearchQuery {
                databases: vec![id.into()],
                all: true,
                ..Default::default()
            })
            .is_err()
        );
        assert!(check_saved_query(SavedSearchQuery::default()).is_err());
        assert!(
            check_saved_query(SavedSearchQuery { databases: vec!["../x".into()], ..Default::default() })
                .is_err()
        );
    }

    #[test]
    fn queries() {
        let (dbs, all, rest) = split("db=a&white=Carlsen&db=b&db=a&sort=date&desc=true&limit=5").unwrap();
        assert_eq!((dbs, all), (vec!["a".to_owned(), "b".to_owned()], false));
        let q = games_query(&rest).unwrap();
        assert_eq!((q.white.as_str(), q.desc, q.limit), ("Carlsen", true, Some(5)));
        let (dbs, all, _) = split("all=true").unwrap();
        assert!(dbs.is_empty() && all);
        assert!(games_query(&split("sort=nonsense").unwrap().2).is_err());
    }
}
