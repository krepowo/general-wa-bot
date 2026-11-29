import pino from "pino";

const log = pino({
    transport: {
        targets: [
            {
                target: "pino-pretty",
                options: {
                    colorize: true,
                    translateTime: "SYS:standard",
                    ignore: "pid,hostname",
                },
            },
            {
                target: "pino/file",
                options: { destination: "logs/bot.log", mkdir: true, append: true },
            },
        ],
    },
});

export default log;
