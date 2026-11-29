# Krep Whatsapp Bot

A simple WhatsApp bot for downloading media from IG/FB/TT/X, and doing some Whatsapp experiment

## Features

- Download media (video/image/document) from Instagram, Facebook, Twitter, and TikTok links.
- Image-to-sticker conversion:
  - **Private chat**: send any image (with or without a caption) and it is converted automatically.
  - **Group chat**: send an image or video with the caption `.s` to convert it.
  - Videos become animated stickers (10 second cap, 1 MB WebP ceiling with EXIF metadata); images stay static (100 KB ceiling).
  - Output is a 512×512 WebP, auto-compressed to stay under WhatsApp's sticker size limit.
- Sound stickers: send a photo or video with the caption `.as`, the bot replies asking for an MP3/voice note, and the next audio message in the chat completes the sound sticker. Videos with their own audio track convert immediately. Audio is converted to Ogg Opus and capped at 10 seconds.
- Shared chat themes: `.theme` alone lists the presets; `.theme <ColorScheme>` changes the theme for everyone in the chat (e.g. `.theme Royal-Blue`, sent as `Royal-Blue@Minimal`); send an image with caption `.theme` to set that image as the wallpaper for everyone (optionally `.theme <ColorScheme>` in the same reply to combine both); `.theme reset` restores the default. Requires the grafted WAProto and the `mediatype` patch in `vendor/baileys`.

## Sticker Metadata

Sticker pack name, author, and pack id are read from `config.js` and embedded into every sticker (static, animated, and sound stickers):

```js
stickerPackName: "Downloader Bot",
stickerAuthor: "downloader-bot-wa",
stickerPackId: "com.github.downloaderbot.stickers",
```

## Group Chat Behavior

- By default, the bot responds to everyone in group chats (no mention required).
- Set `groupMentionOnly: true` in `config.js` to make the bot only respond when explicitly mentioned (e.g., `@botname download this video`).
- The whitelist feature only applies to personal chats, not group chats.

## Setup

```sh
# Clone the repository
git clone https://github.com/krepowo/whatsapp-downloader-bot.git
cd whatsapp-downloader-bot

# Install dependencies
npm install

# Rename config.js.example to config.js and edit it to your needs
cp config.js.example config.js
nano config.js

# Start the bot
npm start
```

## Development

```sh
npm run lint        # check code formatting
npm run lint:fix    # auto-fix formatting issues
```
