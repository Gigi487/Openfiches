-- Schema del database: sistema fiches Poker & Blackjack.
-- Le fiches sono crediti virtuali esclusivamente ludici.
--
-- Principio contabile: partita doppia. Ogni movimento è una riga di ledger_transactions composta da
-- ledger_postings la cui somma è sempre zero (verificato da un constraint trigger differito).
-- I saldi in accounts sono una proiezione aggiornata SOLO dal trigger sull'inserimento dei posting.
-- Registro, posting e audit sono in sola aggiunta: UPDATE e DELETE sono bloccati da trigger.
-- Tutte le date sono in UTC.

CREATE TYPE "GameType" AS ENUM ('POKER', 'BLACKJACK');
CREATE TYPE "SessionStatus" AS ENUM ('DRAFT', 'WAITING', 'RUNNING', 'PAUSED', 'CLOSED', 'ARCHIVED');
CREATE TYPE "ParticipantStatus" AS ENUM ('PENDING', 'ACTIVE', 'REJECTED', 'LEFT', 'REMOVED', 'ELIMINATED');
CREATE TYPE "AccountKind" AS ENUM ('AVAILABLE', 'LOCKED', 'BANK', 'POT');
CREATE TYPE "TxType" AS ENUM ('CREDIT', 'DEBIT', 'LOCK', 'REFUND', 'WIN', 'LOSS', 'ADJUSTMENT', 'TRANSFER', 'REVERSAL');
CREATE TYPE "RoundStatus" AS ENUM ('ACTIVE', 'SETTLED', 'VOIDED');
CREATE TYPE "AuthStatus" AS ENUM ('ACTIVE', 'PENDING', 'REVOKED');

-- ── Lobby e partecipanti ────────────────────────────────────────────────────
CREATE TABLE game_sessions (
  id                   UUID PRIMARY KEY,
  code                 TEXT NOT NULL,
  name                 TEXT NOT NULL,
  dealer_name          TEXT NOT NULL DEFAULT 'Dealer',   -- nome mostrato nel registro e nel riepilogo
  dealer_password_hash TEXT NOT NULL,                    -- scrypt: nessuno può leggerla, nemmeno dal database
  game_type            "GameType" NOT NULL,
  status               "SessionStatus" NOT NULL DEFAULT 'DRAFT',
  config               JSONB NOT NULL,
  denominations        JSONB NOT NULL,
  is_private           BOOLEAN NOT NULL DEFAULT false,
  require_approval     BOOLEAN NOT NULL DEFAULT true,
  runtime              JSONB NOT NULL DEFAULT '{}',      -- bottone, orologio del torneo, sabot
  version              INTEGER NOT NULL DEFAULT 0,
  round_counter        INTEGER NOT NULL DEFAULT 0,
  summary              JSONB,
  created_at           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at           TIMESTAMP(3),
  paused_at            TIMESTAMP(3),
  closed_at            TIMESTAMP(3),
  archived_at          TIMESTAMP(3)
);
CREATE UNIQUE INDEX game_sessions_code_key ON game_sessions(code);
CREATE INDEX game_sessions_created_at_idx ON game_sessions(created_at);

CREATE TABLE participants (
  id              UUID PRIMARY KEY,
  session_id      UUID NOT NULL REFERENCES game_sessions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  nickname        TEXT NOT NULL,
  nickname_key    TEXT NOT NULL,
  seat            INTEGER,
  status          "ParticipantStatus" NOT NULL DEFAULT 'PENDING',
  sitting_out     BOOLEAN NOT NULL DEFAULT false,
  finish_position INTEGER,
  rebuys          INTEGER NOT NULL DEFAULT 0,
  add_ons         INTEGER NOT NULL DEFAULT 0,
  joined_at       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_at     TIMESTAMP(3),
  left_at         TIMESTAMP(3)
);
CREATE UNIQUE INDEX participants_session_id_nickname_key_key ON participants(session_id, nickname_key);
-- Un seggio può essere occupato da un solo partecipante attivo
CREATE UNIQUE INDEX participants_seat_key ON participants(session_id, seat)
  WHERE seat IS NOT NULL AND status IN ('PENDING', 'ACTIVE');

-- ── Accessi ─────────────────────────────────────────────────────────────────
-- kind DEALER = dispositivo che gestisce una o più lobby; DEVICE = dispositivo di un giocatore
CREATE TABLE auth_sessions (
  id             UUID PRIMARY KEY,
  token_hash     TEXT NOT NULL,
  kind           TEXT NOT NULL,
  status         "AuthStatus" NOT NULL DEFAULT 'ACTIVE',
  participant_id UUID REFERENCES participants(id) ON DELETE SET NULL ON UPDATE CASCADE,
  user_agent     TEXT,
  created_at     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at     TIMESTAMP(3) NOT NULL,
  revoked_at     TIMESTAMP(3),
  revoke_reason  TEXT
);
CREATE UNIQUE INDEX auth_sessions_token_hash_key ON auth_sessions(token_hash);
CREATE INDEX auth_sessions_participant_id_idx ON auth_sessions(participant_id);

-- Autorizzazione di un dispositivo a gestire una lobby: nasce quando la crea o ne inserisce la password.
CREATE TABLE dealer_grants (
  id              UUID PRIMARY KEY,
  auth_session_id UUID NOT NULL REFERENCES auth_sessions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  session_id      UUID NOT NULL REFERENCES game_sessions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX dealer_grants_auth_session_id_session_id_key ON dealer_grants(auth_session_id, session_id);
CREATE INDEX dealer_grants_session_id_idx ON dealer_grants(session_id);

-- ── Registro delle fiches ───────────────────────────────────────────────────
CREATE TABLE accounts (
  id             UUID PRIMARY KEY,
  session_id     UUID NOT NULL REFERENCES game_sessions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  participant_id UUID REFERENCES participants(id) ON DELETE SET NULL ON UPDATE CASCADE,
  kind           "AccountKind" NOT NULL,
  balance        INTEGER NOT NULL DEFAULT 0,
  updated_at     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- I conti dei giocatori e il piatto non possono mai diventare negativi.
  -- Il BANK (cassa del tavolo) è la controparte delle emissioni e può andare in negativo.
  CONSTRAINT accounts_non_negative CHECK (kind = 'BANK' OR balance >= 0),
  CONSTRAINT accounts_kind_owner CHECK (
    (kind IN ('AVAILABLE', 'LOCKED') AND participant_id IS NOT NULL) OR
    (kind IN ('BANK', 'POT') AND participant_id IS NULL)
  )
);
CREATE INDEX accounts_session_id_idx ON accounts(session_id);
-- Un solo conto per tipo per partecipante, un solo BANK/POT per sessione
CREATE UNIQUE INDEX accounts_participant_kind_key ON accounts(participant_id, kind) WHERE participant_id IS NOT NULL;
CREATE UNIQUE INDEX accounts_session_house_kind_key ON accounts(session_id, kind) WHERE participant_id IS NULL;

CREATE TABLE ledger_operations (
  id                   UUID PRIMARY KEY,
  session_id           UUID NOT NULL REFERENCES game_sessions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  kind                 TEXT NOT NULL,
  actor_role           TEXT NOT NULL DEFAULT 'SYSTEM',   -- DEALER, PLAYER o SYSTEM
  actor_name           TEXT NOT NULL DEFAULT 'Sistema',
  actor_participant_id UUID,
  round_id             UUID,
  description          TEXT NOT NULL,
  reason               TEXT,
  reverses_id          UUID,                             -- se presente, questa operazione storna quella indicata
  created_at           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Al massimo uno storno per operazione
CREATE UNIQUE INDEX ledger_operations_reverses_id_key ON ledger_operations(reverses_id);
CREATE INDEX ledger_operations_session_id_created_at_idx ON ledger_operations(session_id, created_at);

CREATE TABLE ledger_transactions (
  id             UUID PRIMARY KEY,
  seq            BIGSERIAL NOT NULL,
  operation_id   UUID NOT NULL REFERENCES ledger_operations(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  session_id     UUID NOT NULL REFERENCES game_sessions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  participant_id UUID,
  type           "TxType" NOT NULL,
  amount         INTEGER NOT NULL CONSTRAINT ledger_transactions_amount_positive CHECK (amount >= 0),
  round_id       UUID,
  description    TEXT NOT NULL,
  metadata       JSONB,
  created_at     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX ledger_transactions_seq_key ON ledger_transactions(seq);
CREATE INDEX ledger_transactions_session_id_seq_idx ON ledger_transactions(session_id, seq);
CREATE INDEX ledger_transactions_participant_id_seq_idx ON ledger_transactions(participant_id, seq);
CREATE INDEX ledger_transactions_operation_id_idx ON ledger_transactions(operation_id);

CREATE TABLE ledger_postings (
  id             BIGSERIAL PRIMARY KEY,
  transaction_id UUID NOT NULL REFERENCES ledger_transactions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  account_id     UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  delta          INTEGER NOT NULL CONSTRAINT ledger_postings_delta_nonzero CHECK (delta <> 0)
);
CREATE INDEX ledger_postings_transaction_id_idx ON ledger_postings(transaction_id);
CREATE INDEX ledger_postings_account_id_idx ON ledger_postings(account_id);

-- ── Mani e risultati ────────────────────────────────────────────────────────
CREATE TABLE rounds (
  id                      UUID PRIMARY KEY,
  session_id              UUID NOT NULL REFERENCES game_sessions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  number                  INTEGER NOT NULL,
  game_type               "GameType" NOT NULL,
  status                  "RoundStatus" NOT NULL DEFAULT 'ACTIVE',
  state                   JSONB NOT NULL,
  history                 JSONB NOT NULL DEFAULT '[]',   -- stati precedenti, per «annulla ultima azione»
  settlement_operation_id UUID,
  started_at              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_at                TIMESTAMP(3)
);
CREATE UNIQUE INDEX rounds_session_id_number_key ON rounds(session_id, number);
-- Una sola mano attiva per lobby
CREATE UNIQUE INDEX rounds_one_active_per_session ON rounds(session_id) WHERE status = 'ACTIVE';

CREATE TABLE round_results (
  id             UUID PRIMARY KEY,
  round_id       UUID NOT NULL REFERENCES rounds(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  session_id     UUID NOT NULL,
  participant_id UUID NOT NULL REFERENCES participants(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  game_type      "GameType" NOT NULL,
  wagered        INTEGER NOT NULL,
  returned       INTEGER NOT NULL,
  net            INTEGER NOT NULL,
  outcome        TEXT NOT NULL,
  details        JSONB,
  created_at     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT round_results_values CHECK (wagered >= 0 AND returned >= 0)
);
CREATE UNIQUE INDEX round_results_round_id_participant_id_key ON round_results(round_id, participant_id);
CREATE INDEX round_results_session_id_idx ON round_results(session_id);
CREATE INDEX round_results_participant_id_idx ON round_results(participant_id);

-- ── Richieste duplicate e audit ─────────────────────────────────────────────
CREATE TABLE idempotency_keys (
  scope      TEXT NOT NULL,
  key        TEXT NOT NULL,
  route      TEXT NOT NULL,
  response   JSONB,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (scope, key)
);

CREATE TABLE audit_logs (
  id                   BIGSERIAL PRIMARY KEY,
  session_id           UUID,
  actor_name           TEXT,
  actor_participant_id UUID,
  action               TEXT NOT NULL,
  details              JSONB,
  ip                   TEXT,
  created_at           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX audit_logs_session_id_idx ON audit_logs(session_id);
CREATE INDEX audit_logs_created_at_idx ON audit_logs(created_at);

-- ── Registro in sola aggiunta ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION fiches_forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Registro in sola aggiunta: % non consentito su %. Usare un''operazione di storno o rettifica.', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_operations_append_only BEFORE UPDATE OR DELETE ON "ledger_operations"
  FOR EACH ROW EXECUTE FUNCTION fiches_forbid_mutation();
CREATE TRIGGER ledger_transactions_append_only BEFORE UPDATE OR DELETE ON "ledger_transactions"
  FOR EACH ROW EXECUTE FUNCTION fiches_forbid_mutation();
CREATE TRIGGER ledger_postings_append_only BEFORE UPDATE OR DELETE ON "ledger_postings"
  FOR EACH ROW EXECUTE FUNCTION fiches_forbid_mutation();
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION fiches_forbid_mutation();

-- ── Proiezione dei saldi: aggiornata solo dai posting ───────────────────────
CREATE OR REPLACE FUNCTION fiches_apply_posting() RETURNS trigger AS $$
BEGIN
  UPDATE "accounts" SET "balance" = "balance" + NEW."delta", "updated_at" = now() WHERE "id" = NEW."account_id";
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conto % inesistente', NEW."account_id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_postings_apply AFTER INSERT ON "ledger_postings"
  FOR EACH ROW EXECUTE FUNCTION fiches_apply_posting();

-- ── Partita doppia: ogni transazione deve chiudere a zero (verifica al commit) ──
CREATE OR REPLACE FUNCTION fiches_check_balanced() RETURNS trigger AS $$
DECLARE
  total BIGINT;
BEGIN
  SELECT COALESCE(SUM("delta"), 0) INTO total FROM "ledger_postings" WHERE "transaction_id" = NEW."transaction_id";
  IF total <> 0 THEN
    RAISE EXCEPTION 'Transazione % non bilanciata (somma posting = %)', NEW."transaction_id", total;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER ledger_postings_balanced AFTER INSERT ON "ledger_postings"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fiches_check_balanced();

-- Le transazioni devono appartenere alla stessa sessione dei conti movimentati
CREATE OR REPLACE FUNCTION fiches_check_posting_session() RETURNS trigger AS $$
BEGIN
  IF (SELECT "session_id" FROM "accounts" WHERE "id" = NEW."account_id") <>
     (SELECT "session_id" FROM "ledger_transactions" WHERE "id" = NEW."transaction_id") THEN
    RAISE EXCEPTION 'Posting tra sessioni diverse non consentito';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER ledger_postings_same_session BEFORE INSERT ON "ledger_postings"
  FOR EACH ROW EXECUTE FUNCTION fiches_check_posting_session();
