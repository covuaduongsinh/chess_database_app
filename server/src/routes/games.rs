//! Reading a database: pages of the game list (sorted, filtered by header
//! search), one game, and the position tree with its top games and lines
//! (the app's Reference tab, OPEN-14). Saving a game: adding games or
//! replacing one, as a job that takes the database's writer slot.

use std::sync::Arc;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use chess_core::game::Game;
use chess_core::pgn::{PgnReader, write_game};
use chess_core::position;
use chess_core::shakmaty::Chess;
use chess_db::reference::LINES_JOB_GAMES;
use chess_db::{
    GameId, IndexPlan, NoProgress, PreparedGame, find_position, reference_lines, reference_overview,
};
use chess_jobs::JobError;

use crate::access::require;
use crate::audit::Target;
use crate::auth::Auth;
use crate::error::{ApiError, ApiResult};
use crate::jobs::{thousands, to_job_error};
use crate::listing::{ListFor, Listing, compacted_since, listing, parse_fen, renumbered};
use crate::pool::{LinesKey, OpenDb, writer_busy};
use crate::routes::imports::{busy, index_within_quota, quota_exceeded, room};
use crate::routes::json_body;
use crate::routes::maintenance::{check_epoch, check_epoch_now};
use crate::store::{DbMeta, User};
use crate::wire::{
    Access, FenQuery, GameDto, GamePage, GameRowDto, GamesAnswer, GamesQuery, HeadersDto, OpeningDto,
    ReferenceDto, ReferenceLinesDto, SaveGame, SaveStartedDto, lines_dto, notation_of, reference_dto,
};
use crate::{AppState, blocking};

/// The most a save's PGN may take: bulk goes through the import route.
const MAX_SAVE_PGN: usize = 1024 * 1024;
/// Games a save writes at most at once.
const MAX_SAVE_GAMES: usize = 100;

/// A page of the game list: `?sort=white&desc=true&offset=0&limit=50`, plus
/// any header criteria (`white=`, `black=`, `text=`, `yearFrom=`…), `fen=`
/// for the games reaching a position (SRCH-03) and `deleted=`.
pub async fn page(
    State(state): State<Arc<AppState>>,
    auth: Auth,
    Path(id): Path<String>,
    Query(q): Query<GamesQuery>,
) -> ApiResult<Json<GamesAnswer>> {
    blocking(move || {
        let (meta, _) = require(&state.store, &auth.user, &id, Access::Read)?;
        let open = state.open_db(&id)?;
        // Made again once if a compaction renumbered the games meanwhile.
        for _ in 0..2 {
            let list = match listing(&state, &open, &meta, &auth.user, &q, ListFor::Page)? {
                Listing::Ready(list) => list,
                Listing::Job(job) => return Ok(Json(GamesAnswer::Job { job })),
            };
            let offset = q.offset as usize;
            let page = list.slice(offset, offset.saturating_add(q.page_limit() as usize));
            let db = open.lock();
            if compacted_since(&db, &list) {
                continue;
            }
            let rows = db.rows(&page)?.into_iter().map(GameRowDto::from).collect();
            return Ok(Json(GamesAnswer::Ready(GamePage {
                total: list.len() as u32,
                offset: q.offset,
                rows,
            })));
        }
        Err(renumbered())
    })
    .await
}

/// One game: its row, headers, PGN and move tree.
pub async fn game(
    State(state): State<Arc<AppState>>,
    auth: Auth,
    Path((id, game)): Path<(String, String)>,
) -> ApiResult<Json<GameDto>> {
    blocking(move || {
        require(&state.store, &auth.user, &id, Access::Read)?;
        let game: GameId = game.parse().map_err(|_| ApiError::not_found())?;
        let open = state.open_db(&id)?;
        let (g, row) = {
            let db = open.lock();
            if game >= db.count() {
                return Err(ApiError::not_found());
            }
            (db.read_game(game)?, db.row(game)?)
        };
        Ok(Json(GameDto {
            id: game,
            row: row.into(),
            headers: HeadersDto::from(&g.headers),
            start_fen: g.setup.as_ref().map(position::to_fen),
            pgn: write_game(&g),
            notation: notation_of(&g),
            opening: chess_core::openings::classify(&g).map(OpeningDto::from),
        }))
    })
    .await
}

fn fen_position(q: &FenQuery) -> ApiResult<Chess> {
    parse_fen(q.fen.as_deref())
}

/// Starts bringing the position index up to date when it isn't (after a
/// cancelled import, or a crash in one), unless a job writes already or
/// there's no room for it: none at all, or no more than when the last build
/// stopped at the quota. It counts toward the quota. Blocking.
pub fn ensure_index(state: &Arc<AppState>, open: &Arc<OpenDb>, meta: &DbMeta, user: &User) {
    let mut writer = open.writer.lock().expect("writer lock");
    if writer_busy(&writer, &state.jobs.manager) {
        return;
    }
    let plan = {
        let db = open.lock();
        db.positions().plan(db.count())
    };
    if plan == IndexPlan::UpToDate {
        return;
    }
    let room = match room(state, meta) {
        Ok(room) => room,
        Err(e) => {
            log::warn!("database {}: quota check: {}", meta.id, e.message);
            return;
        }
    };
    let stopped_at = open.cache.lock().expect("cache lock").index_stopped_at;
    if let Some(room) = room
        && (room == 0 || stopped_at.is_some_and(|at| room <= at))
    {
        return;
    }
    let (st, o, m) = (state.clone(), open.clone(), meta.clone());
    let job =
        state.jobs.spawn("index", "Indexing positions".into(), (&meta.id, &meta.name), user, move |ctx| {
            let s = index_within_quota(&st, &o, &m, ctx)?;
            Ok(format!("Indexed the positions of {} games", thousands(u64::from(s.games))))
        });
    *writer = Some(job);
}

/// The position tree at `?fen=` (the start when left out): each move with
/// its games, score, Hot and best players, and the top games. Fast at any
/// position: it reads the position index.
pub async fn tree(
    State(state): State<Arc<AppState>>,
    auth: Auth,
    Path(id): Path<String>,
    Query(q): Query<FenQuery>,
) -> ApiResult<Json<ReferenceDto>> {
    let pos = fen_position(&q)?;
    blocking(move || {
        let (meta, _) = require(&state.store, &auth.user, &id, Access::Read)?;
        let open = state.open_db(&id)?;
        ensure_index(&state, &open, &meta, &auth.user);
        let overview = reference_overview(&open.db, &pos)?;
        let indexed = open.lock().positions().is_built();
        Ok(Json(reference_dto(&pos, overview, indexed)))
    })
    .await
}

/// The main line and the most played lines from `?fen=`. They're counted
/// from every game reaching the position, so from 50,000 games on this
/// starts a job and returns it (`kind: "job"`): ask again once it's done.
/// Results are kept until the database changes.
pub async fn lines(
    State(state): State<Arc<AppState>>,
    auth: Auth,
    Path(id): Path<String>,
    Query(q): Query<FenQuery>,
) -> ApiResult<Json<ReferenceLinesDto>> {
    let pos = fen_position(&q)?;
    blocking(move || {
        let (meta, _) = require(&state.store, &auth.user, &id, Access::Read)?;
        let open = state.open_db(&id)?;
        ensure_index(&state, &open, &meta, &auth.user);
        let key = {
            let db = open.lock();
            LinesKey {
                position: position::hash(&pos),
                generation: db.generation(),
                indexed: db.positions().covered(),
            }
        };
        {
            let mut cache = open.cache.lock().expect("cache lock");
            if let Some(lines) = cache.lines(&key) {
                return Ok(Json(ReferenceLinesDto::Ready { lines: Box::new(lines) }));
            }
            if let Some((job, games)) = cache.lines_job(&key, &state.jobs.manager) {
                return Ok(Json(ReferenceLinesDto::Job { job, games }));
            }
        }
        let hits = find_position(&open.db, &pos)?;
        let games = hits.entries.len() as u32;
        if hits.entries.len() < LINES_JOB_GAMES {
            let lines = lines_dto(&pos, &reference_lines(&open.db, &pos, &hits, &NoProgress)?);
            open.cache.lock().expect("cache lock").put_lines(key, lines.clone());
            return Ok(Json(ReferenceLinesDto::Ready { lines: Box::new(lines) }));
        }
        let mut cache = open.cache.lock().expect("cache lock");
        // Asked twice at once: the first one's job.
        if let Some((job, games)) = cache.lines_job(&key, &state.jobs.manager) {
            return Ok(Json(ReferenceLinesDto::Job { job, games }));
        }
        let o = open.clone();
        let label = format!("Counting the lines of {} games", thousands(u64::from(games)));
        let job = state.jobs.spawn("lines", label, (&meta.id, &meta.name), &auth.user, move |ctx| {
            let lines = lines_dto(&pos, &reference_lines(&o.db, &pos, &hits, ctx).map_err(to_job_error)?);
            o.cache.lock().expect("cache lock").put_lines(key, lines);
            Ok("Counted the lines".to_owned())
        });
        cache.add_lines_job(key, job, games);
        Ok(Json(ReferenceLinesDto::Job { job, games }))
    })
    .await
}

/// The games in a PGN sent to save. A game with a warning (an unreadable
/// move dropped) is refused rather than saved incomplete.
fn save_games(pgn: &str) -> ApiResult<Vec<Game>> {
    if pgn.trim().is_empty() {
        return Err(ApiError::bad_request("The PGN is empty"));
    }
    let mut games = Vec::new();
    for parsed in PgnReader::new(pgn.as_bytes()) {
        let parsed = parsed.map_err(|e| ApiError::bad_request(format!("The PGN can't be read: {e}")))?;
        let Some(game) = parsed.game else {
            let why = parsed.warnings.first().map_or("it can't be read", |w| w.message.as_str());
            return Err(ApiError::bad_request(format!(
                "Game {} in the PGN was skipped: {why}",
                parsed.index + 1
            )));
        };
        if let Some(w) = parsed.warnings.first() {
            return Err(ApiError::bad_request(format!(
                "Game {} in the PGN has a move that can't be read: {}",
                parsed.index + 1,
                w.message
            )));
        }
        if game.mainline_len() == 0 && game.headers == chess_core::game::Headers::default() {
            return Err(ApiError::bad_request("The PGN isn't a game: it has no headers and no moves"));
        }
        games.push(game);
        if games.len() > MAX_SAVE_GAMES {
            return Err(ApiError::bad_request(format!(
                "Save at most {MAX_SAVE_GAMES} games at once: import a PGN file for more"
            )));
        }
    }
    if games.is_empty() {
        return Err(ApiError::bad_request("The PGN has no game"));
    }
    Ok(games)
}

/// Checks the save may run now and starts it as a job holding the database's
/// writer slot (so imports and compactions wait for it, or it waits for
/// them: busy, 409). Blocking.
fn start_save(
    state: &Arc<AppState>,
    auth: &Auth,
    meta: DbMeta,
    req: SaveGame,
    replace: Option<GameId>,
) -> ApiResult<SaveStartedDto> {
    if req.pgn.len() > MAX_SAVE_PGN {
        return Err(ApiError::too_large(format!(
            "A saved game's PGN can have at most {} KB: import a PGN file for more",
            MAX_SAVE_PGN / 1024
        )));
    }
    check_epoch(&meta, req.id_epoch)?;
    let games = save_games(&req.pgn)?;
    if replace.is_some() && games.len() != 1 {
        return Err(ApiError::bad_request("Replacing a game takes a PGN with one game"));
    }
    if room(state, &meta)? == Some(0) {
        return Err(quota_exceeded());
    }
    let open = state.open_db(&meta.id)?;
    let mut writer = open.writer.lock().expect("writer lock");
    if writer_busy(&writer, &state.jobs.manager) {
        return Err(busy());
    }
    // With the writer slot held no compaction runs: the epoch and the game
    // count hold the ids this save writes.
    let first = {
        let db = open.lock();
        check_epoch_now(state, &meta.id, req.id_epoch)?;
        match replace {
            Some(id) if id >= db.count() => return Err(ApiError::not_found()),
            Some(id) => id,
            None => db.count(),
        }
    };
    let count = games.len() as u32;
    let st = state.clone();
    let o = open.clone();
    let m = meta.clone();
    let epoch = req.id_epoch;
    let label = match (replace, count) {
        (Some(_), _) => format!("Saving a game into {}", meta.name),
        (None, 1) => format!("Adding a game to {}", meta.name),
        (None, n) => format!("Adding {} games to {}", thousands(u64::from(n)), meta.name),
    };
    let job = state.jobs.spawn("save", label, (&meta.id, &meta.name), &auth.user, move |ctx| {
        {
            let mut db = o.lock();
            check_epoch_now(&st, &m.id, epoch).map_err(|e| JobError::Failed(e.message))?;
            match replace {
                Some(id) => db.replace(id, &games[0]).map_err(to_job_error)?,
                None => {
                    let prepared: Vec<PreparedGame> = games.iter().map(PreparedGame::new).collect();
                    db.append_prepared(&prepared).map_err(to_job_error)?;
                }
            }
        }
        index_within_quota(&st, &o, &m, ctx)?;
        Ok(match (replace, count) {
            (Some(_), _) => "Saved the game".to_owned(),
            (None, 1) => "Added 1 game".to_owned(),
            (None, n) => format!("Added {} games", thousands(u64::from(n))),
        })
    });
    *writer = Some(job);
    let action = if replace.is_some() { "games.save" } else { "games.add" };
    let detail = Some(format!("{count} games"));
    state.audit(action, Some(&auth.user), Target::Database(&meta), detail, Some(&auth.client));
    Ok(SaveStartedDto { job, game: first, count })
}

/// `POST /api/databases/{id}/games`: adds the games of a PGN (write access),
/// as a job. Answers 202 with the job and the ids the games take.
pub async fn add(
    State(state): State<Arc<AppState>>,
    auth: Auth,
    Path(id): Path<String>,
    body: Bytes,
) -> ApiResult<(StatusCode, Json<SaveStartedDto>)> {
    let saved = blocking(move || {
        let (meta, _) = require(&state.store, &auth.user, &id, Access::Write)?;
        let req: SaveGame = json_body(&body)?;
        start_save(&state, &auth, meta, req, None)
    })
    .await?;
    Ok((StatusCode::ACCEPTED, Json(saved)))
}

/// `PUT /api/databases/{id}/games/{game}`: replaces a game's headers and
/// moves with a PGN of one game (write access), as a job. The game keeps
/// its id and whether it's marked as deleted.
pub async fn save(
    State(state): State<Arc<AppState>>,
    auth: Auth,
    Path((id, game)): Path<(String, String)>,
    body: Bytes,
) -> ApiResult<(StatusCode, Json<SaveStartedDto>)> {
    let saved = blocking(move || {
        let (meta, _) = require(&state.store, &auth.user, &id, Access::Write)?;
        let game: GameId = game.parse().map_err(|_| ApiError::not_found())?;
        let req: SaveGame = json_body(&body)?;
        start_save(&state, &auth, meta, req, Some(game))
    })
    .await?;
    Ok((StatusCode::ACCEPTED, Json(saved)))
}
