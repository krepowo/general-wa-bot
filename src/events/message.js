import config from "../../config.js";
import { downloadMediaMessage, generateMessageIDV2, normalizeMessageContent, proto } from "@whiskeysockets/baileys";
import { imageToSticker } from "../utils/sticker.js";
import { sendAudioSticker, toOggOpus, videoHasAudio, videoToAnimatedSticker } from "../utils/audio-sticker.js";
import { pendingKey, setPending, takePending } from "../utils/pending.js";
import { uploadChatWallpaper } from "../utils/chat-wallpaper.js";
import { download } from "../utils/downloader.js";
import log from "../utils/logger.js";

const isGroupMsg = (remoteJid) => {
    return remoteJid?.endsWith("@g.us");
};

// Text replies can be rejected by the server (ack error 479, smax-invalid) when device
// sessions are stale. Retry once so the recipient does not see "waiting for this message".
const waitForAck = (socket, msgId, timeoutMs) =>
    new Promise((resolve) => {
        if (!msgId) return resolve(null);
        const cleanup = () => {
            clearTimeout(timer);
            socket.ev.off("messages.update", onUpdate);
        };
        const onUpdate = (updates) => {
            for (const update of updates || []) {
                if (update?.key?.id !== msgId) continue;
                const status = update?.update?.status;
                if (status === 0) {
                    cleanup();
                    return resolve(update.update.messageStubParameters?.[0] ?? "error");
                }
                if (typeof status === "number" && status >= 2) {
                    cleanup();
                    return resolve(null);
                }
            }
        };
        const timer = setTimeout(() => {
            cleanup();
            resolve(null);
        }, timeoutMs);
        socket.ev.on("messages.update", onUpdate);
    });

const sendText = async (socket, jid, text, options = {}, attempts = 2) => {
    let sent;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        sent = await socket.sendMessage(jid, { text }, options);
        const error = await waitForAck(socket, sent?.key?.id, 3500);
        if (!error) return sent;
        log.warn(`Text ${sent?.key?.id} rejected (${error}), retry ${attempt}/${attempts}`);
        await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    return sent;
};

export const messageUpsert = {
    event: "messages.upsert",
    handler: async function ({ messages, type }) {
        // Use the dynamically-bound socket (bound via .bind(sock) in index.js)
        const socket = this;
        try {
            if (type !== "notify") return;

            const m = messages?.[0];
            if (!m?.message) return;

            const remoteJid = m.key?.remoteJid;
            const isGroup = isGroupMsg(remoteJid);
            const sender = m.key?.participant?.replace(/@s\.whatsapp\.net/g, "") || remoteJid?.replace(/@s\.whatsapp\.net|@g\.us/g, "");

            // Whitelist — only applies to personal chats
            if (config.enableWhitelist && !isGroup) {
                if (!sender || !config.whitelist.includes(sender)) {
                    log.info(`Blocked message from ${sender} due to not in whitelist`);
                    return;
                }
            }

            // In group chats, only respond to mentions (the bot's own number)
            if (isGroup && config.groupMentionOnly !== false) {
                const botNumber = socket?.user?.id?.replace(/:.*@/s, "") || "";
                const mentionedJids = m.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
                if (!mentionedJids.some((jid) => jid.includes(botNumber))) {
                    return;
                }
            }

            // Mark as read
            try {
                await socket.readMessages([m.key]);
                log.info(`Marked message as read for JID: ${remoteJid}`);
            } catch (err) {
                log.warn(`Failed to mark message as read: ${err?.message || err}`);
            }

            // Resolve content explicitly — never via Object.keys()[0]: in groups, keys[0] is often
            // messageContextInfo / senderKeyDistributionMessage, not the actual message type
            const mContent = normalizeMessageContent(m.message);
            const hasImage = !!mContent.imageMessage;
            const hasVideo = !!mContent.videoMessage;
            const messageText =
                mContent.conversation || mContent.imageMessage?.caption || mContent.extendedTextMessage?.text || mContent.videoMessage?.caption || "";

            // Ping
            if (messageText.trim() === ".ping") {
                try {
                    await sendText(socket, remoteJid, "pong", { quoted: m });
                    log.info(`Sent pong to ${remoteJid}`);
                } catch (err) {
                    log.warn(`Failed to send pong: ${err?.message || err}`);
                }
                return;
            }

            // .help — command list
            if (messageText.trim() === ".help") {
                try {
                    await sendText(
                        socket,
                        remoteJid,
                        "Commands:\n" +
                            ".ping - health check\n" +
                            ".theme - list preset themes\n" +
                            ".theme <ColorScheme> - shared chat theme (e.g. .theme Royal-Blue)\n" +
                            ".theme (reply to an image) - custom wallpaper for everyone\n" +
                            ".theme reset - restore default theme\n" +
                            ".s (image/video caption, group) - convert image or video to sticker\n" +
                            ".as (photo/video caption) - sound sticker: bot asks for the MP3 next\n" +
                            "Image/video without caption (private chat) - auto sticker\n" +
                            "Send an IG/FB/Twitter/TikTok link - download media",
                        { quoted: m },
                    );
                    log.info(`Sent help to ${remoteJid}`);
                } catch (err) {
                    log.warn(`Failed to send help: ${err?.message || err}`);
                }
                return;
            }

            // .theme [ColorScheme] | .theme reset | reply to an image with .theme — shared chat theme
            const themeMatch = messageText.trim().match(/^\.theme(?:\s+(\S+))?$/i);
            if (themeMatch) {
                const arg = themeMatch[1];
                const normalizeScheme = (value) => (value.includes("@") ? value : `${value}@Minimal`);
                const quotedContent = mContent.extendedTextMessage?.contextInfo?.quotedMessage
                    ? normalizeMessageContent(mContent.extendedTextMessage.contextInfo.quotedMessage)
                    : null;
                const wallpaperContent = hasImage ? mContent : quotedContent?.imageMessage ? quotedContent : null;
                // Bare ".theme" without an image just lists the presets
                if (!arg && !wallpaperContent?.imageMessage) {
                    await sendText(
                        socket,
                        remoteJid,
                        "Preset themes: kirim .theme <nama>\n" +
                            "1. Default-Blue\n" +
                            "2. Default-Blue@Tonal\n" +
                            "3. Emerald\n" +
                            "4. Emerald@Tonal\n" +
                            "5. Pink\n" +
                            "6. Red\n" +
                            "7. Royal-Blue\n" +
                            "8. Tyrian-Purple\n" +
                            "9. WhatsApp-Green\n" +
                            "Wallpaper custom: reply ke foto lalu kirim .theme\n" +
                            "Reset: .theme reset",
                        { quoted: m },
                    );
                    return;
                }
                const isReset = arg?.toLowerCase() === "reset";
                try {
                    let chatThemeSetting;
                    if (wallpaperContent?.imageMessage) {
                        const buffer = await downloadMediaMessage(
                            { key: m.key, message: wallpaperContent },
                            "buffer",
                            {},
                            { logger: log, reuploadRequest: socket.updateMediaMessage },
                        );
                        if (!buffer) throw new Error("Failed to download wallpaper image");
                        const customImage = await uploadChatWallpaper(socket, buffer);
                        chatThemeSetting = {
                            settingTimestampMs: Date.now(),
                            ...(arg && !isReset ? { colorSchemeId: normalizeScheme(arg) } : {}),
                            customImage,
                        };
                    } else if (isReset) {
                        chatThemeSetting = { settingTimestampMs: Date.now(), clearTheme: true };
                    } else {
                        chatThemeSetting = { settingTimestampMs: Date.now(), colorSchemeId: normalizeScheme(arg) };
                    }
                    const themeMsgId = await socket.relayMessage(
                        remoteJid,
                        {
                            protocolMessage: {
                                type: proto.Message.ProtocolMessage.Type.CHAT_THEME_SETTING,
                                chatThemeSetting,
                            },
                        },
                        { messageId: generateMessageIDV2(socket.user?.id), additionalAttributes: { type: "media" } },
                    );
                    const ackError = await waitForAck(socket, themeMsgId, 3500);
                    const label = wallpaperContent?.imageMessage ? "wallpaper custom" : isReset ? "reset" : arg;
                    if (ackError) {
                        log.warn(`Chat theme ${themeMsgId} rejected (${ackError})`);
                        await sendText(socket, remoteJid, "❌ Gagal mengganti tema (ditolak server)", { quoted: m });
                    } else {
                        log.info(`Sent chat theme (${label}) to ${remoteJid}`);
                        const confirmation = wallpaperContent?.imageMessage
                            ? "✅ Wallpaper custom dipasang untuk semua orang"
                            : isReset
                              ? "✅ Tema dikembalikan ke default"
                              : `✅ Tema diganti: ${arg}`;
                        await sendText(socket, remoteJid, confirmation, { quoted: m });
                    }
                } catch (err) {
                    log.error(`Chat theme failed: ${err?.message || err}`);
                    try {
                        await sendText(socket, remoteJid, "❌ Gagal mengganti tema", { quoted: m });
                    } catch (sendErr) {
                        log.warn(`Failed to send theme error notice: ${sendErr?.message || sendErr}`);
                    }
                }
                return;
            }

            // Pending sound sticker: the next audio (voice note, audio file or audio document) completes it
            const isDocumentAudio =
                mContent.documentMessage?.mimetype?.startsWith("audio/") || /\.(mp3|ogg|opus|m4a|wav)$/i.test(mContent.documentMessage?.fileName || "");
            const isAudioInput = !!mContent.audioMessage || !!isDocumentAudio;
            if (isAudioInput) {
                const pending = takePending(pendingKey(remoteJid, sender));
                if (pending) {
                    try {
                        const audioBuffer = await downloadMediaMessage(m, "buffer", {}, { logger: log, reuploadRequest: socket.updateMediaMessage });
                        if (!audioBuffer) throw new Error("Failed to download audio");
                        const sticker = pending.isVideo ? await videoToAnimatedSticker(pending.visual) : await imageToSticker(pending.visual);
                        const audio = await toOggOpus(audioBuffer);
                        const msgId = await sendAudioSticker(socket, remoteJid, sticker, audio, { isAnimated: pending.isVideo });
                        const ackError = await waitForAck(socket, msgId, 4000);
                        if (ackError) {
                            log.warn(`Audio sticker ${msgId} rejected (${ackError})`);
                            await sendText(socket, remoteJid, "❌ Gagal mengirim audio sticker (ditolak server)", { quoted: m });
                        } else {
                            log.info(`Sent audio sticker (${pending.isVideo ? "video" : "image"} + audio) to ${remoteJid}`);
                        }
                    } catch (err) {
                        log.error(`Audio sticker failed: ${err?.message || err}`);
                        try {
                            await sendText(socket, remoteJid, "❌ Gagal membuat audio sticker", { quoted: m });
                        } catch (sendErr) {
                            log.warn(`Failed to send audio sticker error notice: ${sendErr?.message || sendErr}`);
                        }
                    }
                    return;
                }
            }

            // .as — sound sticker (sticker + audio track)
            if (messageText.trim().toLowerCase() === ".as") {
                const quotedContent = mContent.extendedTextMessage?.contextInfo?.quotedMessage
                    ? normalizeMessageContent(mContent.extendedTextMessage.contextInfo.quotedMessage)
                    : null;
                const videoSource = mContent.videoMessage ? mContent : quotedContent?.videoMessage ? quotedContent : null;
                const imageSource = mContent.imageMessage ? mContent : quotedContent?.imageMessage ? quotedContent : null;
                const quotedAudio = quotedContent?.audioMessage;
                try {
                    if (videoSource?.videoMessage) {
                        const video = await downloadMediaMessage(
                            { key: m.key, message: videoSource },
                            "buffer",
                            {},
                            { logger: log, reuploadRequest: socket.updateMediaMessage },
                        );
                        if (!video) throw new Error("Failed to download video");
                        if (!(await videoHasAudio(video))) {
                            setPending(pendingKey(remoteJid, sender), video, true);
                            await sendText(
                                socket,
                                remoteJid,
                                "🎵 Video ini tidak punya audio. Kirim file MP3 atau voice note sekarang — saya gabungkan dengan video ini. Berlaku 5 menit.",
                                { quoted: m },
                            );
                            return;
                        }
                        const [sticker, audio] = await Promise.all([videoToAnimatedSticker(video), toOggOpus(video)]);
                        const msgId = await sendAudioSticker(socket, remoteJid, sticker, audio);
                        const ackError = await waitForAck(socket, msgId, 4000);
                        if (ackError) {
                            log.warn(`Audio sticker ${msgId} rejected (${ackError})`);
                            await sendText(socket, remoteJid, "❌ Gagal mengirim audio sticker (ditolak server)", { quoted: m });
                        } else {
                            log.info(`Sent audio sticker (video) to ${remoteJid}`);
                        }
                    } else if (imageSource?.imageMessage && quotedAudio) {
                        const [image, audioBuffer] = await Promise.all([
                            downloadMediaMessage(
                                { key: m.key, message: imageSource },
                                "buffer",
                                {},
                                { logger: log, reuploadRequest: socket.updateMediaMessage },
                            ),
                            downloadMediaMessage(
                                { key: m.key, message: quotedContent },
                                "buffer",
                                {},
                                { logger: log, reuploadRequest: socket.updateMediaMessage },
                            ),
                        ]);
                        if (!image || !audioBuffer) throw new Error("Failed to download image or audio");
                        const sticker = await imageToSticker(image);
                        const audio = await toOggOpus(audioBuffer);
                        const msgId = await sendAudioSticker(socket, remoteJid, sticker, audio, { isAnimated: false });
                        const ackError = await waitForAck(socket, msgId, 4000);
                        if (ackError) {
                            log.warn(`Audio sticker ${msgId} rejected (${ackError})`);
                            await sendText(socket, remoteJid, "❌ Gagal mengirim audio sticker (ditolak server)", { quoted: m });
                        } else {
                            log.info(`Sent audio sticker (image + audio) to ${remoteJid}`);
                        }
                    } else if (imageSource?.imageMessage) {
                        const image = await downloadMediaMessage(
                            { key: m.key, message: imageSource },
                            "buffer",
                            {},
                            { logger: log, reuploadRequest: socket.updateMediaMessage },
                        );
                        if (!image) throw new Error("Failed to download image");
                        setPending(pendingKey(remoteJid, sender), image, false);
                        await sendText(
                            socket,
                            remoteJid,
                            "🎵 Kirim file MP3 atau voice note sekarang — saya gabungkan dengan foto ini jadi sticker bersuara. Berlaku 5 menit.",
                            { quoted: m },
                        );
                    } else {
                        await sendText(socket, remoteJid, "Kirim foto/video dengan caption .as untuk membuat sticker bersuara", { quoted: m });
                    }
                } catch (err) {
                    log.error(`Audio sticker failed: ${err?.message || err}`);
                    try {
                        await sendText(socket, remoteJid, "❌ Gagal membuat audio sticker", { quoted: m });
                    } catch (sendErr) {
                        log.warn(`Failed to send audio sticker error notice: ${sendErr?.message || sendErr}`);
                    }
                }
                return;
            }

            // ".s" without media — hint
            if (!hasImage && !hasVideo && messageText.trim() === ".s") {
                try {
                    await socket.sendMessage(remoteJid, { text: "Kirim gambar atau video dengan caption .s" }, { quoted: m });
                } catch (err) {
                    log.warn(`Failed to send .s hint: ${err?.message || err}`);
                }
                return;
            }

            // Sticker flow: image -> static sticker, video -> animated sticker
            // Group: requires ".s" caption; private chat: media converts automatically
            const hasUrl = messageText.includes("https://") || messageText.includes("http://");
            const wantsSticker = (hasImage || hasVideo) && !hasUrl && (isGroup ? messageText.trim().startsWith(".s") : true);

            if (wantsSticker) {
                try {
                    const buffer = await downloadMediaMessage(m, "buffer", {}, { logger: log, reuploadRequest: socket.updateMediaMessage });
                    if (!buffer) throw new Error("Failed to download media");

                    const sticker = hasVideo ? await videoToAnimatedSticker(buffer) : await imageToSticker(buffer);

                    await socket.sendMessage(remoteJid, { sticker }, { quoted: m });
                    log.info(`Sent ${hasVideo ? "animated" : "static"} sticker to ${remoteJid}`);
                } catch (err) {
                    log.error(`Sticker conversion failed: ${err?.message || err}`);
                    try {
                        await socket.sendMessage(remoteJid, { text: "❌ Gagal membuat sticker" }, { quoted: m });
                    } catch (sendErr) {
                        log.warn(`Failed to send sticker error notice: ${sendErr?.message || sendErr}`);
                    }
                }
                return;
            }

            // Downloader flow
            if (messageText.includes("https://") || messageText.includes("http://")) {
                let processingMsg;
                try {
                    processingMsg = await socket.sendMessage(remoteJid, { text: "⌛ Memproses link..." }, { quoted: m });
                    log.info(`Sent processing status to ${remoteJid}`);
                } catch (err) {
                    log.warn(`Failed to send processing status: ${err?.message || err}`);
                }

                try {
                    const result = await download(messageText);

                    if (!result?.success) {
                        await socket.sendMessage(remoteJid, { text: `❌ Gagal: ${result?.message || "Terjadi kesalahan"}` }, { quoted: processingMsg || m });
                        log.info(`Download failed for ${remoteJid}: ${result?.message || "Unknown error"}`);
                        return;
                    }

                    const media = result?.data?.media?.[0];
                    if (!media) {
                        await socket.sendMessage(remoteJid, { text: "❌ Gagal: Media tidak ditemukan" }, { quoted: processingMsg || m });
                        log.info(`No media found in download result for ${remoteJid}`);
                        return;
                    }

                    const type = media.type;
                    const url = media.url;

                    if (type === "video") {
                        await socket.sendMessage(remoteJid, { video: { url }, caption: "✅ Selesai!" }, { quoted: processingMsg || m });
                        log.info(`Successfully sent video to ${remoteJid}`);
                    } else if (type === "image") {
                        await socket.sendMessage(remoteJid, { image: { url }, caption: "✅ Selesai!" }, { quoted: processingMsg || m });
                        log.info(`Successfully sent image to ${remoteJid}`);
                    } else {
                        await socket.sendMessage(
                            remoteJid,
                            { document: { url }, fileName: `file.${media.extension}`, caption: "✅ Selesai!" },
                            { quoted: processingMsg || m },
                        );
                        log.info(`Successfully sent document (${media.extension}) to ${remoteJid}`);
                    }
                } catch (err) {
                    log.error(`Error during download/send flow: ${err?.message || err}`);
                    try {
                        await socket.sendMessage(remoteJid, { text: "❌ Gagal: Terjadi kesalahan saat memproses link" }, { quoted: processingMsg || m });
                    } catch (sendErr) {
                        log.warn(`Failed to send failure notice: ${sendErr?.message || sendErr}`);
                    }
                }
            }
        } catch (err) {
            log.error(`Unhandled error in messages.upsert handler: ${err?.message || err}`);
        }
    },
};
