import { unlink } from "node:fs/promises";
import { encryptedStream } from "@whiskeysockets/baileys";
import log from "./logger.js";

const WALLPAPER_MEDIA_TYPE = "chat-wallpaper-image";

export const uploadChatWallpaper = async (socket, imageBuffer, { dimLevel = 0.3 } = {}) => {
    const { encFilePath, mediaKey, fileEncSha256, fileSha256 } = await encryptedStream(imageBuffer, WALLPAPER_MEDIA_TYPE, { logger: log });
    let directPath;
    try {
        const uploaded = await socket.waUploadToServer(encFilePath, {
            mediaType: WALLPAPER_MEDIA_TYPE,
            fileEncSha256B64: fileEncSha256.toString("base64"),
            timeoutMs: 60000,
        });
        directPath = uploaded?.directPath;
    } finally {
        await unlink(encFilePath).catch(() => {});
    }
    if (!directPath) throw new Error("Wallpaper upload returned no directPath");
    return { directPath, mediaKey, fileEncSha256, fileSha256, dimLevel };
};
