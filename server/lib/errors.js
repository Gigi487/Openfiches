const STATUS = {
  BAD_REQUEST: 400,
  VALIDATION: 422,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INSUFFICIENT_FUNDS: 409,
  INVALID_STATE: 409,
  NOT_YOUR_TURN: 409,
  ILLEGAL_ACTION: 422,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

export class AppError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
    this.status = STATUS[code];
  }
}

export const fail = {
  badRequest: (m, d) => new AppError('BAD_REQUEST', m, d),
  forbidden: (m = 'Operazione non consentita per il tuo ruolo') => new AppError('FORBIDDEN', m),
  notFound: (m = 'Elemento non trovato') => new AppError('NOT_FOUND', m),
  conflict: (m) => new AppError('CONFLICT', m),
  funds: (m = 'Saldo disponibile insufficiente') => new AppError('INSUFFICIENT_FUNDS', m),
  state: (m) => new AppError('INVALID_STATE', m),
  turn: (m = 'Non è il tuo turno') => new AppError('NOT_YOUR_TURN', m),
  illegal: (m) => new AppError('ILLEGAL_ACTION', m),
  auth: (m = 'Accesso richiesto') => new AppError('UNAUTHENTICATED', m),
};

/** Nome del vincolo violato (unicità o CHECK), se l'errore arriva da PostgreSQL. */
export const violatedConstraint = (err) =>
  err?.code === '23505' || err?.code === '23514' ? (err.constraint ?? '') : null;

const CONSTRAINTS = {
  accounts_non_negative: () => fail.funds(),
  rounds_one_active_per_session: () => fail.state('C’è già una mano in corso'),
  participants_seat_key: () => fail.conflict('Posto già occupato'),
  participants_session_id_nickname_key_key: () => fail.conflict('Nickname già in uso in questa sessione'),
  ledger_operations_reverses_id_key: () => fail.conflict('Operazione già stornata'),
};

/** Traduce gli errori previsti del database in messaggi per l'utente; null se l'errore è inatteso. */
export function mapDbError(err) {
  const known = CONSTRAINTS[violatedConstraint(err)];
  if (known) return known();
  if (err?.code === '23505') return fail.conflict('Operazione in conflitto con un dato già esistente');
  const msg = err instanceof Error ? err.message : String(err);
  if (/Registro in sola aggiunta/.test(msg))
    return fail.state('Il registro non può essere modificato: usa uno storno');
  if (/non bilanciata/.test(msg))
    return new AppError('INTERNAL', 'Operazione contabile non bilanciata: annullata');
  return null;
}
