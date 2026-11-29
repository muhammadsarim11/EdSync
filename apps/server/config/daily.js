// Thin Daily.co REST client (https://docs.daily.co/reference/rest-api). Rooms
// are private: nobody can join without a meeting token minted here, and the
// tokens carry the user's identity and whether they are the room owner.

const DAILY_API = 'https://api.daily.co/v1';

export const getDailyConfig = () => {
  const apiKey = process.env.DAILY_API_KEY;
  const domain = process.env.DAILY_DOMAIN;
  if (!apiKey || !domain) return null;
  return { apiKey, domain };
};

export const liveRoomName = (lectureId) => `edsync-${lectureId}`;

const dailyFetch = async (config, path, { method = 'GET', body } = {}) => {
  const res = await fetch(`${DAILY_API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000)
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
};

// Spending guard rails for Daily, which bills per participant-minute with no
// hard cap. Live classes are refused once this calendar month's usage gets
// within `reserveMinutes` of the free allowance, and every room is capped in
// size and length so a single class can't run up an open-ended bill.
export const getLiveClassLimits = (env = process.env) => ({
  freeMinutes: Number(env.DAILY_FREE_MINUTES) || 10000,
  reserveMinutes: Number(env.DAILY_MINUTES_RESERVE) || 1000,
  maxParticipants: Number(env.DAILY_MAX_PARTICIPANTS) || 30,
  maxClassMinutes: Number(env.DAILY_MAX_CLASS_MINUTES) || 120
});

// Participant-minutes for a page of Daily /meetings records. Each participant
// counts their own time in the call; for a meeting that is still running, a
// participant without a final duration is counted up to `nowSeconds`. A
// meeting without a participant breakdown falls back to the upper bound of
// duration x peak participants, so the estimate errs towards "used more".
export const participantMinutes = (meetings, nowSeconds = Math.floor(Date.now() / 1000)) => {
  let seconds = 0;
  for (const m of meetings) {
    const people = Array.isArray(m.participants) ? m.participants : [];
    if (people.length) {
      for (const p of people) {
        if (Number.isFinite(p.duration)) seconds += p.duration;
        else if (m.ongoing && Number.isFinite(p.join_time)) seconds += Math.max(0, nowSeconds - p.join_time);
      }
    } else if (Number.isFinite(m.duration)) {
      seconds += m.duration * Math.max(1, Number(m.max_participants) || 1);
    } else if (m.ongoing && Number.isFinite(m.start_time)) {
      seconds += Math.max(0, nowSeconds - m.start_time) * Math.max(1, Number(m.max_participants) || 1);
    }
  }
  return Math.ceil(seconds / 60);
};

const monthStartSeconds = (now = new Date()) =>
  Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000);

// Total participant-minutes used on this Daily account since the start of the
// current UTC month, across every meeting (paged 100 at a time). Throws if
// Daily can't be asked - callers treat "unknown" as "don't start a class".
export const getMonthlyParticipantMinutes = async (config, now = new Date()) => {
  const start = monthStartSeconds(now);
  const nowSeconds = Math.floor(now.getTime() / 1000);
  let total = 0;
  let after;
  for (let page = 0; page < 50; page++) {
    const query = `timeframe_start=${start}&limit=100${after ? `&starting_after=${after}` : ''}`;
    const res = await dailyFetch(config, `/meetings?${query}`);
    if (!res.ok) throw new Error(`Daily usage lookup failed (${res.status})`);
    const meetings = Array.isArray(res.data.data) ? res.data.data : [];
    total += participantMinutes(meetings, nowSeconds);
    if (meetings.length < 100) return total;
    after = meetings[meetings.length - 1].id;
  }
  return total;
};

// Creates the room, or reuses it if a previous "start" already did (Daily
// answers 400 "already exists"), so starting a class is idempotent.
export const ensureRoom = async (config, roomName, expiresAtSeconds, { maxParticipants } = {}) => {
  const created = await dailyFetch(config, '/rooms', {
    method: 'POST',
    body: {
      name: roomName,
      privacy: 'private',
      properties: {
        exp: expiresAtSeconds,
        eject_at_room_exp: true,
        enable_chat: false,
        ...(maxParticipants ? { max_participants: maxParticipants } : {})
      }
    }
  });
  if (created.ok) return created.data.url;

  const existing = await dailyFetch(config, `/rooms/${roomName}`);
  if (existing.ok) return existing.data.url;

  throw new Error(`Daily room creation failed (${created.status})`);
};

export const createMeetingToken = async (
  config,
  { roomName, userId, userName, isOwner, expiresAtSeconds }
) => {
  const res = await dailyFetch(config, '/meeting-tokens', {
    method: 'POST',
    body: {
      properties: {
        room_name: roomName,
        user_id: userId,
        user_name: userName,
        is_owner: isOwner,
        exp: expiresAtSeconds
      }
    }
  });
  if (!res.ok) throw new Error(`Daily token creation failed (${res.status})`);
  return res.data.token;
};

export const deleteRoom = async (config, roomName) => {
  const res = await dailyFetch(config, `/rooms/${roomName}`, { method: 'DELETE' });
  // 404 means it is already gone, which is what we wanted.
  if (!res.ok && res.status !== 404) throw new Error(`Daily room deletion failed (${res.status})`);
};
