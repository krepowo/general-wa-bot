import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateWAMessageFromContent, prepareWAMessageMedia } from "@whiskeysockets/baileys";
import { buildStickerExif, injectWebpExif } from "./webp-exif.js";
import log from "./logger.js";

const run = promisify(execFile);

const MAX_STICKER_BYTES = 1000 * 1024;
const MAX_SECONDS = 10;
const MAX_AUDIO_SECONDS = 9.9;
const WEBP_LADDER = [
    [512, 60, 15],
    [384, 60, 15],
    [320, 60, 15],
    [384, 45, 12],
    [320, 45, 12],
    [256, 45, 10],
    [320, 30, 10],
    [256, 30, 8],
    [256, 20, 8],
];

const STICKER_EXIF = buildStickerExif({
    pack: "Downloader Bot",
    author: "downloader-bot-wa",
    packId: "com.github.downloaderbot.sound",
});

const withTempDir = async (fn) => {
    const dir = await mkdtemp(path.join(tmpdir(), "audio-sticker-"));
    try {
        return await fn(dir);
    } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
};

export const videoToAnimatedSticker = async (videoBuffer) =>
    withTempDir(async (dir) => {
        const input = path.join(dir, "input.bin");
        await writeFile(input, videoBuffer);
        for (const [size, quality, fps] of WEBP_LADDER) {
            const output = path.join(dir, `sticker-${size}-${quality}-${fps}.webp`);
            await run(
                "ffmpeg",
                [
                    "-y",
                    "-v",
                    "error",
                    "-t",
                    String(MAX_SECONDS),
                    "-i",
                    input,
                    "-vf",
                    `fps=${fps},scale=${size}:${size}:force_original_aspect_ratio=increase,crop=${size}:${size}`,
                    "-loop",
                    "0",
                    "-c:v",
                    "libwebp_anim",
                    "-lossless",
                    "0",
                    "-q:v",
                    String(quality),
                    "-preset",
                    "default",
                    "-an",
                    output,
                ],
                { maxBuffer: 16 * 1024 * 1024, timeout: 120000 },
            );
            const raw = await readFile(output);
            const stamped = injectWebpExif(raw, STICKER_EXIF, { width: size, height: size });
            log.debug(`Animated sticker ${stamped.length} bytes (${size}x${size} q=${quality} fps=${fps})`);
            if (stamped.length <= MAX_STICKER_BYTES) return stamped;
        }
        throw new Error("Animated sticker exceeds WhatsApp size limit");
    });

export const toOggOpus = async (inputBuffer) =>
    withTempDir(async (dir) => {
        const input = path.join(dir, "input.bin");
        const step = path.join(dir, "step1.ogg");
        const output = path.join(dir, "audio.ogg");
        await writeFile(input, inputBuffer);
        await run("ffmpeg", ["-y", "-v", "error", "-t", String(MAX_AUDIO_SECONDS), "-i", input, "-vn", "-c:a", "libopus", "-b:a", "64k", step], {
            maxBuffer: 16 * 1024 * 1024,
            timeout: 60000,
        });
        await run("ffmpeg", ["-y", "-v", "error", "-i", step, "-ac", "1", "-c:a", "libopus", "-b:a", "32k", output], {
            maxBuffer: 16 * 1024 * 1024,
            timeout: 60000,
        });
        const audio = await readFile(output);
        if (!audio.length) throw new Error("Audio conversion produced an empty file");
        return audio;
    });

export const videoHasAudio = async (videoBuffer) =>
    withTempDir(async (dir) => {
        const input = path.join(dir, "input.bin");
        await writeFile(input, videoBuffer);
        try {
            const { stdout } = await run("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type", "-of", "csv=p=0", input], {
                maxBuffer: 1024 * 1024,
                timeout: 30000,
            });
            return stdout.trim().length > 0;
        } catch {
            return false;
        }
    });

export const stampStickerExif = (buffer) => injectWebpExif(buffer, STICKER_EXIF, { width: 512, height: 512 });

export const sendAudioSticker = async (socket, jid, stickerBuffer, audioBuffer, { isAnimated = true } = {}) => {
    const uploadOpts = { upload: socket.waUploadToServer, logger: log, mediaUploadTimeoutMs: 60000 };
    const { stickerMessage } = await prepareWAMessageMedia({ sticker: stickerBuffer }, uploadOpts);
    stickerMessage.isAnimated = isAnimated;
    stickerMessage.width = 512;
    stickerMessage.height = 512;
    const { audioMessage } = await prepareWAMessageMedia({ audio: audioBuffer }, uploadOpts);
    stickerMessage.audioMessage = audioMessage;

    const content = { audioStickerMessage: { message: { stickerMessage } } };
    const waMsg = generateWAMessageFromContent(jid, content, { userJid: socket.user.id });
    await socket.relayMessage(jid, waMsg.message, { messageId: waMsg.key.id });
    return waMsg.key.id;
};
