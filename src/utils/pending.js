const store = new Map();

const TTL_MS = 5 * 60 * 1000;

export const PENDING_TTL_MS = TTL_MS;

export const pendingKey = (jid, sender) => `${jid}:${sender}`;

export const setPending = (key, visual, isVideo) => {
    store.set(key, { visual, isVideo, at: Date.now() });
};

export const takePending = (key) => {
    const entry = store.get(key);
    if (!entry) return null;
    store.delete(key);
    if (Date.now() - entry.at > TTL_MS) return null;
    return entry;
};

export const pendingCount = () => store.size;
