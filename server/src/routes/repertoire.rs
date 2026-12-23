//! Personal repertoire lines (OPEN-05): named lines a user marks as theirs,
//! per colour, kept in the metadata store (never in a shared database and
//! never written to the audit log). Each line is validated as a legal move
//! sequence from its starting position before it is saved.

use std::sync::Arc;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use chess_core::position::{from_fen, parse_uci};
use chess_core::shakmaty::{Chess, Color, Position};

use crate::auth::Auth;
use crate::error::{ApiError, ApiResult};
use crate::routes::{check_name, json_body};
use crate::store::RepertoireRow;
use crate::wire::{RepertoireColor, RepertoireLineDto, RepertoireLineRequest};
use crate::{AppState, blocking};

/// Moves a repertoire line may hold at most.
pub const MAX_REPERTOIRE_MOVES: usize = 1000;

struct CheckedLine {
    name: String,
    color: RepertoireColor,
    start_fen: Option<String>,
    moves: Vec<String>,
}

fn check_line(req: RepertoireLineRequest) -> ApiResult<CheckedLine> {
    let name = check_name(&req.name)?;
    if req.moves.is_empty() {
        return Err(ApiError::bad_request("A repertoire line needs at least one move"));
    }
    if req.moves.len() > MAX_REPERTOIRE_MOVES {
        return Err(ApiError::bad_request(format!(
            "A repertoire line holds at most {MAX_REPERTOIRE_MOVES} moves"
        )));
    }
    let start_fen = req.start_fen.as_deref().map(str::trim).filter(|f| !f.is_empty());
    let mut pos = match start_fen {
        Some(fen) => from_fen(fen).map_err(|e| ApiError::bad_request(format!("Bad FEN: {e}")))?,
        None => Chess::default(),
    };
    let turn = if pos.turn() == Color::White { RepertoireColor::White } else { RepertoireColor::Black };
    if turn != req.color {
        return Err(ApiError::bad_request(
            "The side to move in the starting position must be the line's colour",
        ));
    }
    let mut moves = Vec::with_capacity(req.moves.len());
    for (i, raw) in req.moves.iter().enumerate() {
        let uci = raw.trim().to_ascii_lowercase();
        let mv = parse_uci(&pos, &uci)
            .ok_or_else(|| ApiError::bad_request(format!("Illegal move at ply {}: {raw}", i + 1)))?;
        pos.play_unchecked(mv);
        moves.push(uci);
    }
    Ok(CheckedLine { name, color: req.color, start_fen: start_fen.map(str::to_owned), moves })
}

fn line_dto(row: RepertoireRow) -> ApiResult<RepertoireLineDto> {
    let color = RepertoireColor::parse(&row.color)
        .ok_or_else(|| ApiError::internal(format!("unknown repertoire colour {}", row.color)))?;
    let moves: Vec<String> = serde_json::from_str(&row.moves).map_err(ApiError::internal)?;
    Ok(RepertoireLineDto {
        id: row.id,
        name: row.name,
        color,
        start_fen: row.start_fen,
        moves,
        created_at: row.created_at,
    })
}

/// `GET /api/repertoire`: the caller's repertoire lines, white first.
pub async fn lines(
    State(state): State<Arc<AppState>>,
    auth: Auth,
) -> ApiResult<Json<Vec<RepertoireLineDto>>> {
    let rows = blocking(move || state.store.repertoire_lines(auth.user.id)).await?;
    let list = rows.into_iter().map(line_dto).collect::<ApiResult<Vec<_>>>()?;
    Ok(Json(list))
}

/// `POST /api/repertoire` `{name, color, startFen?, moves}`: saves one line
/// for the caller after checking every move is legal from the start.
pub async fn save(
    State(state): State<Arc<AppState>>,
    auth: Auth,
    body: Bytes,
) -> ApiResult<(StatusCode, Json<RepertoireLineDto>)> {
    let req: RepertoireLineRequest = json_body(&body)?;
    let line = check_line(req)?;
    let moves_json = serde_json::to_string(&line.moves).map_err(ApiError::internal)?;
    let row = blocking(move || {
        state.store.save_repertoire_line(
            auth.user.id,
            &line.name,
            line.color.as_str(),
            line.start_fen.as_deref(),
            &moves_json,
        )
    })
    .await?;
    Ok((StatusCode::CREATED, Json(line_dto(row)?)))
}

/// `DELETE /api/repertoire/{id}`: forgets one of the caller's lines.
pub async fn delete(
    State(state): State<Arc<AppState>>,
    auth: Auth,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let id: i64 = id.parse().map_err(|_| ApiError::not_found())?;
    let deleted = blocking(move || state.store.delete_repertoire_line(auth.user.id, id)).await?;
    if deleted { Ok(StatusCode::NO_CONTENT) } else { Err(ApiError::not_found()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_are_checked_and_canonicalised() {
        let ok = check_line(RepertoireLineRequest {
            name: "  Najdorf  ".into(),
            color: RepertoireColor::White,
            start_fen: None,
            moves: vec!["E2E4".into(), "e7e5".into(), "g1f3".into()],
        })
        .unwrap();
        assert_eq!(ok.name, "Najdorf");
        assert_eq!(ok.moves, ["e2e4", "e7e5", "g1f3"]);
        assert!(ok.start_fen.is_none());

        // Illegal or out-of-turn moves, wrong colour, missing name or moves.
        let bad = |req: RepertoireLineRequest| check_line(req).is_err();
        assert!(bad(RepertoireLineRequest {
            name: "x".into(),
            color: RepertoireColor::White,
            start_fen: None,
            moves: vec!["e2e5".into()],
        }));
        assert!(bad(RepertoireLineRequest {
            name: "x".into(),
            color: RepertoireColor::Black,
            start_fen: None,
            moves: vec!["e2e4".into()],
        }));
        assert!(bad(RepertoireLineRequest {
            name: "x".into(),
            color: RepertoireColor::White,
            start_fen: None,
            moves: vec!["e2e4".into(), "e2e4".into()],
        }));
        assert!(bad(RepertoireLineRequest {
            name: " ".into(),
            color: RepertoireColor::White,
            start_fen: None,
            moves: vec!["e2e4".into()],
        }));
        assert!(bad(RepertoireLineRequest {
            name: "x".into(),
            color: RepertoireColor::White,
            start_fen: None,
            moves: vec![],
        }));
        assert!(bad(RepertoireLineRequest {
            name: "x".into(),
            color: RepertoireColor::White,
            start_fen: Some("not a fen".into()),
            moves: vec!["e2e4".into()],
        }));

        // A custom FEN starting with Black to move, Black's line.
        let black_fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
        let black = check_line(RepertoireLineRequest {
            name: "Sicilian".into(),
            color: RepertoireColor::Black,
            start_fen: Some(black_fen.into()),
            moves: vec!["c7c5".into()],
        })
        .unwrap();
        assert_eq!(black.start_fen.as_deref(), Some(black_fen));
        assert_eq!(black.moves, ["c7c5"]);
    }
}
