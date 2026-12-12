const fs = require("fs");

const MENU_BUFFER_CACHE = new Map();
const MAX_MENU_BUFFER_CACHE = 12;
const MENU_IMAGE_MESSAGE_CACHE = new WeakMap();
const MENU_IMAGE_CACHE_TTL_MS = Math.max(5 * 60 * 1000, Number(process.env.CAROUSEL_IMAGE_CACHE_TTL_MS) || 6 * 60 * 60 * 1000);
const MAX_INLINE_MENU_IMAGE_BYTES = Math.max(32 * 1024, Number(process.env.CAROUSEL_IMAGE_MAX_KB) || 180) * 1024;

function readMenuBuffer(media) {
    const cacheKey = media.path;
    const cached = MENU_BUFFER_CACHE.get(cacheKey);
    if (cached) return cached;

    const buffer = fs.readFileSync(media.path);
    MENU_BUFFER_CACHE.set(cacheKey, buffer);
    if (MENU_BUFFER_CACHE.size > MAX_MENU_BUFFER_CACHE) {
        MENU_BUFFER_CACHE.delete(MENU_BUFFER_CACHE.keys().next().value);
    }
    return buffer;
}

async function getCachedMenuImageMessage(sock, media) {
    if (!sock || typeof sock !== "object" || typeof sock.waUploadToServer !== "function") return null;
    let info;
    try { info = fs.statSync(media.path); } catch { return null; }
    if (!info.isFile() || info.size <= 0 || info.size > MAX_INLINE_MENU_IMAGE_BYTES) return null;

    let cache = MENU_IMAGE_MESSAGE_CACHE.get(sock);
    if (!cache) {
        cache = new Map();
        MENU_IMAGE_MESSAGE_CACHE.set(sock, cache);
    }

    const cached = cache.get(media.path);
    if (cached && cached.expiresAt > Date.now()) {
        try { return await cached.promise; } catch { cache.delete(media.path); }
    }

    const promise = (async () => {
        const payload = await generateWAMessageContent(
            { image: readMenuBuffer(media) },
            { upload: sock.waUploadToServer }
        );
        if (!payload?.imageMessage) throw new Error("Baileys não devolveu imageMessage.");
        return payload.imageMessage;
    })();

    cache.set(media.path, { promise, expiresAt: Date.now() + MENU_IMAGE_CACHE_TTL_MS });
    try {
        const imageMessage = await promise;
        if (cache.size > 12) cache.delete(cache.keys().next().value);
        cache.set(media.path, { promise: Promise.resolve(imageMessage), expiresAt: Date.now() + MENU_IMAGE_CACHE_TTL_MS });
        return imageMessage;
    } catch (error) {
        cache.delete(media.path);
        console.warn("[MENU] Imagem inline indisponível:", error?.message || error);
        return null;
    }
}

const {
    proto,
    generateWAMessageContent,
    generateWAMessageFromContent,
    isJidGroup
} = require("@whiskeysockets/baileys");

const {
    resolveMenuMedia
} = require("./menuMedia");

const {
    sendCarousel
} = require("../lib/interactiveMenu");

/*
============================================================
ENVIO NORMAL DE MENU
============================================================
*/

async function sendMenuMedia(
    sock,
    jid,
    type,
    caption,
    options = {}
) {

    const media = resolveMenuMedia(type);

    if (!media) {

        return sock.sendMessage(
            jid,
            {
                text: caption
            },
            {
                quoted: options.quoted
            }
        );

    }

    const fileBuffer = readMenuBuffer(media);

    /*
    ============================================================
    VÍDEO
    ============================================================
    */

    if (media.kind === "video") {

        return sock.sendMessage(
            jid,
            {
                video: fileBuffer,
                caption: caption || "",
                gifPlayback: true
            },
            {
                quoted: options.quoted
            }
        );

    }

    /*
    ============================================================
    IMAGEM
    ============================================================
    */

    return sock.sendMessage(
        jid,
        {
            image: fileBuffer,
            caption: caption || ""
        },
        {
            quoted: options.quoted
        }
    );

}

/*
============================================================
MENU COM NATIVE FLOW
============================================================
*/

async function sendMenuNative(
    sock,
    jid,
    caption,
    buttons = [],
    options = {}
) {

    /*
    ============================================================
    HEADER
    ============================================================
    */

    let header = null;

    /*
    ============================================================
    MÍDIA INLINE NO NATIVE FLOW
    ============================================================
    */

    if (options.media) {
        const media = resolveMenuMedia(options.media);

        if (media?.kind === "image") {
            try {
                const imageMessage = await getCachedMenuImageMessage(sock, media);
                header = proto.Message.InteractiveMessage.Header.create({
                    title: options.mediaTitle || "",
                    subtitle: options.mediaSubtitle || "",
                    hasMediaAttachment: Boolean(imageMessage),
                    ...(imageMessage ? { imageMessage } : {})
                });
            } catch (error) {
                console.warn("[MENU] Falha ao preparar imagem inline:", error?.message || error);
                header = proto.Message.InteractiveMessage.Header.create({
                    title: options.mediaTitle || "",
                    subtitle: options.mediaSubtitle || "",
                    hasMediaAttachment: false
                });
            }
        } else if (media?.kind === "video" && fs.existsSync(media.path)) {
            // Fallback de desenvolvimento. O pacote Wispbyte usa JPEG.
            try {
                const payload = await generateWAMessageContent(
                    { video: readMenuBuffer(media) },
                    { upload: sock.waUploadToServer }
                );
                header = proto.Message.InteractiveMessage.Header.create({
                    title: options.mediaTitle || "",
                    subtitle: options.mediaSubtitle || "",
                    hasMediaAttachment: Boolean(payload?.videoMessage),
                    ...(payload?.videoMessage ? { videoMessage: payload.videoMessage } : {})
                });
            } catch (error) {
                console.warn("[MENU] Vídeo inline indisponível:", error?.message || error);
                header = proto.Message.InteractiveMessage.Header.create({
                    title: options.mediaTitle || "",
                    subtitle: options.mediaSubtitle || "",
                    hasMediaAttachment: false
                });
            }
        } else {
            header = proto.Message.InteractiveMessage.Header.create({
                title: options.mediaTitle || "",
                subtitle: options.mediaSubtitle || "",
                hasMediaAttachment: false
            });
        }
    }

    /*
    ============================================================
    BOTÕES
    ============================================================
    */

    const buttonList =
        buttons.map((button) => {

            /*
            ========================================================
            CTA COPY
            ========================================================
            */

            if (button.tipo === "cta_copy") {

                return proto.Message
                    .InteractiveMessage
                    .NativeFlowMessage
                    .NativeFlowButton
                    .create({

                        name: "cta_copy",

                        buttonParamsJson:
                            JSON.stringify({

                                display_text:
                                    button.texto,

                                copy_code:
                                    button.codigo

                            })

                    });

            }

            /*
            ========================================================
            CTA URL
            ========================================================
            */

            if (button.tipo === "cta_url") {

                return proto.Message
                    .InteractiveMessage
                    .NativeFlowMessage
                    .NativeFlowButton
                    .create({

                        name: "cta_url",

                        buttonParamsJson:
                            JSON.stringify({

                                display_text:
                                    button.texto,

                                url:
                                    button.url

                            })

                    });

            }

            /*
            ========================================================
            QUICK REPLY
            ========================================================
            */

            return proto.Message
                .InteractiveMessage
                .NativeFlowMessage
                .NativeFlowButton
                .create({

                    name: "quick_reply",

                    buttonParamsJson:
                        JSON.stringify({

                            display_text:
                                button.texto,

                            id:
                                button.id

                        })

                });

        });

    /*
    ============================================================
    INTERACTIVE MESSAGE
    ============================================================
    */

    const messageData = {};

    /*
    ------------------------------------------------------------
    HEADER
    ------------------------------------------------------------
    */

    if (header) {

        messageData.header = header;

    }

    /*
    ------------------------------------------------------------
    BODY
    ------------------------------------------------------------
    */

    messageData.body =
        proto.Message
            .InteractiveMessage
            .Body
            .create({

                text:
                    caption || ""

            });

    /*
    ------------------------------------------------------------
    FOOTER
    ------------------------------------------------------------
    */

    messageData.footer =
        proto.Message
            .InteractiveMessage
            .Footer
            .create({

                text:
                    "🐻 URSINHO X BOT V2\nby Edilton Ronaldo"

            });

    /*
    ------------------------------------------------------------
    NATIVE FLOW
    ------------------------------------------------------------
    */

    messageData.nativeFlowMessage =
        proto.Message
            .InteractiveMessage
            .NativeFlowMessage
            .create({

                buttons:
                    buttonList,

                messageVersion:
                    1

            });

    /*
    ============================================================
    CREATE INTERACTIVE MESSAGE
    ============================================================
    */

    const interactive =
        proto.Message
            .InteractiveMessage
            .create(
                messageData
            );

    /*
    ============================================================
    GERA WA MESSAGE
    ============================================================
    */

    const waMessage =
        generateWAMessageFromContent(

            jid,

            {
                interactiveMessage:
                    interactive
            },

            {

                userJid:
                    sock.user.id,

                quoted:
                    options.quoted

            }

        );

    /*
    ============================================================
    NODES ADICIONAIS
    ============================================================
    */

    const additionalNodes = [

        {

            tag: "biz",

            attrs: {},

            content: [

                {

                    tag: "interactive",

                    attrs: {

                        type:
                            "native_flow",

                        v:
                            "1"

                    },

                    content: [

                        {

                            tag: "native_flow",

                            attrs: {

                                v:
                                    "9",

                                name:
                                    "mixed"

                            }

                        }

                    ]

                }

            ]

        }

    ];

    /*
    ============================================================
    BOT NODE PRIVADO
    ============================================================
    */

    if (!isJidGroup(jid)) {

        additionalNodes.push({

            tag: "bot",

            attrs: {

                biz_bot:
                    "1"

            }

        });

    }

    /*
    ============================================================
    ENVIO
    ============================================================
    */

    return sock.relayMessage(

        jid,

        waMessage.message,

        {

            messageId:
                waMessage.key.id,

            additionalNodes

        }

    );

}

/*
============================================================
MENU PREMIUM COM CARROSSEL
============================================================
*/

async function sendMenuCarousel(
    sock,
    jid,
    options = {}
) {

    const {

        text = "",

        footer =
            "🐻 URSINHO X BOT V2 • PREMIUM MZ",

        cards = [],

        quoted = null

    } = options;

    return await sendCarousel(

        sock,

        jid,

        {

            text,

            footer,

            cards

        },

        quoted

    );

}

/*
============================================================
EXPORTS
============================================================
*/

module.exports = {

    sendMenuMedia,

    sendMenuNative,

    sendMenuCarousel

};
