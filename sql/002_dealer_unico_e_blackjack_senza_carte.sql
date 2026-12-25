-- Adegua i dati esistenti alle regole nuove. Il registro delle fiches non viene toccato.

-- ── Niente più password: gestisce la lobby solo il dispositivo che l'ha creata ──
ALTER TABLE game_sessions DROP COLUMN dealer_password_hash;

-- ── Chiusura automatica delle lobby dimenticate ──
-- Ultima operazione fatta da una persona (NULL solo per lobby ripristinate da un backup precedente)
ALTER TABLE game_sessions ADD COLUMN last_activity_at TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;

-- ── Pulizia periodica delle chiavi contro i doppi invii ──
CREATE INDEX idempotency_keys_created_at_idx ON idempotency_keys(created_at);

-- ── Poker: tempo per agire sempre presente (0 significava «nessun limite») ──
UPDATE game_sessions SET config = jsonb_set(config, '{moveTimeSeconds}', '60')
  WHERE game_type = 'POKER' AND status NOT IN ('CLOSED', 'ARCHIVED') AND config->>'moveTimeSeconds' = '0';
UPDATE rounds SET state = jsonb_set(state, '{hand,moveTimeSeconds}', '60')
  WHERE game_type = 'POKER' AND status = 'ACTIVE' AND state#>>'{hand,moveTimeSeconds}' = '0';

-- ── Blackjack: le carte restano al tavolo ──
UPDATE game_sessions
  SET config = config - 'cardMode' - 'shuffle' - 'penetration' - 'originalBetsOnly', runtime = runtime - 'shoe'
  WHERE game_type = 'BLACKJACK' AND status NOT IN ('CLOSED', 'ARCHIVED');
-- Mani rimaste a metà: le fasi che non esistono più diventano quelle equivalenti. Chi era già ai pagamenti
-- trova gli esiti proposti e li conferma con un pulsante, come dopo «Annulla pagamenti».
UPDATE rounds
  SET state = state || CASE state->>'phase'
        WHEN 'DEALING' THEN '{"phase": "PLAYING"}'::jsonb
        WHEN 'DEALER' THEN '{"phase": "SETTLEMENT", "reopened": true}'::jsonb
        WHEN 'SETTLEMENT' THEN '{"reopened": true}'::jsonb
        ELSE '{}'::jsonb
      END
  WHERE game_type = 'BLACKJACK' AND status = 'ACTIVE';
-- «Annulla ultima azione» non può tornare a stati registrati con le regole vecchie
UPDATE rounds SET history = '[]'
  WHERE game_type = 'BLACKJACK' AND session_id IN
    (SELECT id FROM game_sessions WHERE status NOT IN ('CLOSED', 'ARCHIVED'));
