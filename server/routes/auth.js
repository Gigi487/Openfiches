// Stato di accesso del dispositivo: lobby che gestisce come dealer e lobby in cui è seduto come giocatore.
import { COOKIE_DEVICE } from '../config.js';
import { db } from '../db.js';
import { createRouter } from '../lib/http.js';

export const authRouter = createRouter();

authRouter.get('/me', async (req) => {
  const { dealer, device } = req.auth;
  const lobbies = dealer?.lobbies.length
    ? await db.sessions.find({ id: dealer.lobbies }, { order: '-createdAt' })
    : [];
  return {
    dealer: dealer && {
      lobbies: lobbies.map(({ id, code, name, gameType, status, createdAt }) => ({
        id,
        code,
        name,
        gameType,
        status,
        createdAt,
      })),
    },
    device: device && {
      participantId: device.participantId,
      sessionId: device.sessionId,
      nickname: device.nickname,
      status: device.status,
    },
  };
});

/** Dimentica il dispositivo del giocatore (es. dopo la fine della sessione). */
authRouter.post('/forget-device', async (req, res) => {
  res.clearCookie(COOKIE_DEVICE);
});
