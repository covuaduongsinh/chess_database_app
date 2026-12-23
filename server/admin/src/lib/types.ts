// The JSON of server/src/wire.rs that the admin UI uses (written by hand:
// keep in step with it).

export type Role = "admin" | "user";
export type Visibility = "private" | "shared" | "server";
export type Access = "read" | "write" | "owner";
export type ShareAccess = "read" | "write";
export type JobState = "running" | "done" | "failed" | "cancelled" | "interrupted";

export interface Me {
  id: number;
  username: string;
  role: Role;
  csrfToken: string | null;
}

export interface SetupStatus {
  needed: boolean;
  /** Anyone may make an account. */
  openSignup: boolean;
  /** "Forgot password" can e-mail a reset link. */
  emailResets: boolean;
}

/** One's own account (`GET /api/me/account`). */
export interface Account {
  username: string;
  role: Role;
  email: string | null;
  quotaBytes: number | null;
  usedBytes: number;
  /** "Forgot password" can e-mail a link. */
  emailResets: boolean;
}

/** A link with a one-time token: an invite or a reset link, shown once. */
export interface Link {
  token: string;
  /** The page taking it: absolute with a public URL set, else a path. */
  url: string;
  expiresAt: number;
  id?: number;
}

export interface Invite {
  id: number;
  role: Role;
  quotaBytes: number | null;
  createdBy: string | null;
  createdAt: number;
  expiresAt: number;
  usedAt: number | null;
  usedBy: string | null;
}

export interface AuditEntry {
  at: number;
  actor: string | null;
  action: string;
  targetKind: string | null;
  targetId: string | null;
  target: string | null;
  detail: string | null;
  client: string | null;
}

export interface AuditPage {
  total: number;
  offset: number;
  days: number;
  entries: AuditEntry[];
}

export interface Backup {
  name: string;
  sizeBytes: number;
  databases: number;
  createdAt: number;
}

export interface Backups {
  configured: boolean;
  everyHours: number | null;
  keep: number;
  backups: Backup[];
}

export interface Twic {
  database: string | null;
  databaseName: string | null;
  everyDays: number;
  lastCheck: number | null;
  lastIssue: number | null;
  issues: { issue: number; importedAt: number; games: number | null }[];
}

/** A database deleted with its owner (metadata only). */
export interface OwnedDatabase {
  id: string;
  name: string;
  games: number;
  sizeBytes: number;
}

export interface User {
  id: number;
  username: string;
  role: Role;
  disabled: boolean;
  quotaBytes: number | null;
  createdAt: number;
  databases: number;
  usedBytes: number;
}

/** A database as the admin sees any of them: metadata only. */
export interface AdminDatabase {
  id: string;
  name: string;
  owner: string;
  ownerId: number;
  visibility: Visibility;
  games: number;
  sizeBytes: number;
  quotaBytes: number | null;
  createdAt: number;
  /** What the admin may do with it as any user; null for another user's private database. */
  access: Access | null;
}

/** A database the caller can read (`GET /api/databases`). */
export interface Database {
  id: string;
  name: string;
  owner: string;
  visibility: Visibility;
  access: Access;
  games: number;
  sizeBytes: number;
  quotaBytes: number | null;
  createdAt: number;
  /** Bumped by each compaction, which renumbers the games. */
  idEpoch: number;
  /** Only on one database's info (`GET /api/databases/{id}`). */
  index?: IndexStatus;
}

/** State of a database's position index (SRCH-04). */
export interface IndexStatus {
  built: boolean;
  /** Games `0..covered` are indexed. */
  covered: number;
  upToDate: boolean;
  maxPly: number;
  sizeBytes: number;
}

export interface AdminJob {
  id: number;
  kind: string;
  state: JobState;
  done: number;
  total: number;
  database: string;
  databaseName: string;
  startedBy: string;
  startedAt: number;
}

export interface ImportReport {
  file: string;
  imported: number;
  skipped: number;
  warningCount: number;
}

export interface JobInfo {
  id: number;
  kind: string;
  label: string;
  state: JobState;
  done: number;
  total: number;
  message: string;
  error: string | null;
  database: string;
  report: ImportReport | null;
}

export interface Disk {
  dataDir: string;
  fsTotalBytes: number | null;
  fsFreeBytes: number | null;
  databases: number;
  databasesBytes: number;
  metadataBytes: number;
  uploadsBytes: number;
  importBytes: number;
}

export interface ImportFile {
  path: string;
  sizeBytes: number;
  kind: "pgn" | "cbh";
}

export interface Token {
  id: number;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface NewToken {
  id: number;
  name: string;
  token: string;
}

export interface GameRow {
  id: number;
  white: string;
  whiteElo: number | null;
  black: string;
  blackElo: number | null;
  result: string;
  date: string;
  event: string;
  site: string;
  round: string;
  eco: string;
  annotator: string;
  plies: number;
  deleted: boolean;
  hasVariations: boolean;
  hasComments: boolean;
  hasAnnotations: boolean;
  hasSetup: boolean;
  opening: string;
}

export interface GamePage {
  total: number;
  offset: number;
  rows: GameRow[];
}

export type GamesAnswer = ({ kind: "ready" } & GamePage) | { kind: "job"; job: number };

/** A chessground drawing on a move: arrow (`dest` set) or circled square. */
export interface Shape {
  orig: string;
  dest?: string;
  brush: "green" | "red" | "blue" | "yellow" | string;
}

export interface NotationMove {
  id: number;
  san: string;
  uci: string;
  moveNumber: number;
  white: boolean;
  nags: number[];
  commentBefore: string;
  commentAfter: string;
  clock: string | null;
  eval: string | null;
  shapes?: Shape[];
  variations: NotationMove[][];
}

export interface Notation {
  rootComment: string;
  moves: NotationMove[];
}

export interface Opening {
  eco: string;
  name: string;
}

/** A game's headers, as the app's `HeadersDto`. */
export interface Headers {
  event: string;
  site: string;
  date: string;
  round: string;
  white: string;
  black: string;
  result: string;
  whiteElo: number | null;
  blackElo: number | null;
  eco: string;
  annotator: string;
  extra: [string, string][];
}

export interface GameDetail {
  id: number;
  row: GameRow;
  headers: Headers;
  startFen: string | null;
  pgn: string;
  notation: Notation;
  opening: Opening | null;
}

/** What saving games started: its job and the game ids it writes. */
export interface SaveStarted {
  job: number;
  game: number;
  count: number;
}

/** A database shared with one user (`GET /api/databases/{id}/shares`). */
export interface Share {
  username: string;
  access: ShareAccess;
}

/** A database offered to another user (`GET /api/transfers`). */
export interface Transfer {
  database: string;
  name: string;
  from: string;
  to: string;
  visibility: Visibility;
  games: number;
  sizeBytes: number;
  createdAt: number;
}

export interface Transfers {
  incoming: Transfer[];
  outgoing: Transfer[];
}

// ---- the position tree and the Reference tab (OPEN-14) ------------------

export interface TreeRow {
  uci: string | null;
  san: string | null;
  games: number;
  whiteWins: number;
  draws: number;
  blackWins: number;
  /** Score for the side to move, 0…1. */
  score: number;
  avgElo: number | null;
  /** Performance rating of the side to move with this move. */
  performance: number | null;
  lastYear: number | null;
}

export interface Hot {
  recent: number;
  share: number;
  allShare: number;
  trend: "up" | "down" | null;
}

export interface BestPlayer {
  name: string;
  surname: string;
  elo: number;
}

export interface ReferenceMove {
  row: TreeRow;
  hot: Hot | null;
  best: BestPlayer[];
}

export interface TopGame {
  id: number;
  white: string;
  whiteElo: number | null;
  black: string;
  blackElo: number | null;
  result: string;
  year: number | null;
  event: string;
  /** Ply where the game first reaches the position. */
  ply: number;
}

/** `GET /api/databases/{id}/tree?fen=` */
export interface ReferenceTree {
  fen: string;
  opening: Opening | null;
  total: TreeRow;
  moves: ReferenceMove[];
  recentFrom: number | null;
  recentTo: number | null;
  topGames: TopGame[];
  indexed: boolean;
  partial: boolean;
  beyondIndex: boolean;
  maxPly: number;
}

export interface LinePosition {
  fen: string;
  san: string | null;
  uci: string | null;
  ply: number;
  moveNumber: number;
  white: boolean;
}

export interface ReferenceLine {
  positions: LinePosition[];
  games: number;
  whiteWins: number;
  draws: number;
  blackWins: number;
  score: number;
  lastYear: number | null;
  avgElo: number | null;
}

export interface Lines {
  fen: string;
  games: number;
  mainLine: ReferenceLine | null;
  lines: ReferenceLine[];
}

/** `GET /api/databases/{id}/lines?fen=` */
export type LinesAnswer = { kind: "ready"; lines: Lines } | { kind: "job"; job: number; games: number };

/** A row of a search across databases (SRCH-13). */
export interface SearchRow {
  database: string;
  databaseName: string;
  row: GameRow;
}

export interface SearchDatabase {
  id: string;
  name: string;
  total: number;
}

export interface SearchPage {
  total: number;
  offset: number;
  databases: SearchDatabase[];
  rows: SearchRow[];
}

export type SearchAnswer =
  | ({ kind: "ready" } & SearchPage)
  | { kind: "job"; job: number; database: string };

/** The game list's query (`wire.rs` `GamesQuery`); empty fields match everything. */
export interface GamesQuery {
  offset?: number;
  limit?: number | null;
  sort?: string | null;
  desc?: boolean;
  white?: string;
  black?: string;
  ignoreColors?: boolean;
  text?: string;
  event?: string;
  site?: string;
  annotator?: string;
  yearFrom?: number | null;
  yearTo?: number | null;
  ecoFrom?: string;
  ecoTo?: string;
  result?: "" | "whiteWins" | "blackWins" | "draw" | "decisive" | null;
  eloMin?: number | null;
  eloMax?: number | null;
  eloMode?: "" | "both" | "either" | "average";
  movesMin?: number | null;
  movesMax?: number | null;
  annotatedOnly?: boolean;
  fen?: string | null;
  deleted?: "" | "hide" | "show" | "only";
}

/** A saved search's query (SRCH-12): criteria, order and database scope, without paging. */
export interface SavedSearchQuery {
  query: GamesQuery;
  databases: string[];
  all: boolean;
}

/** A saved search as listed (`GET /api/searches`). */
export interface SavedSearch {
  id: number;
  name: string;
  query: SavedSearchQuery;
  createdAt: number;
}

/** The colour a repertoire line is for (OPEN-05): the side one plays. */
export type RepertoireColor = "white" | "black";

/** A personal repertoire line (`GET /api/repertoire`). */
export interface RepertoireLine {
  id: number;
  name: string;
  color: RepertoireColor;
  /** The standard start when null. */
  startFen: string | null;
  /** UCI moves, legal from the start. */
  moves: string[];
  createdAt: number;
}
