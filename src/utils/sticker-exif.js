import config from "../../config.js";
import { buildStickerExif, injectWebpExif } from "./webp-exif.js";

const EXIF = buildStickerExif({
    pack: config.stickerPackName || "Downloader Bot",
    author: config.stickerAuthor || "downloader-bot-wa",
    packId: config.stickerPackId || "com.github.downloaderbot.stickers",
});

export const stampStickerExif = (buffer, size = 512) => injectWebpExif(buffer, EXIF, { width: size, height: size });
