const {
    generateWAMessageContent,
    generateWAMessageFromContent,
    proto,
    isJidGroup
} = require("@whiskeysockets/baileys");

const fs = require("node:fs");
const { resolveMenuMedia } = require("../services/menuMedia");

// Cache por socket: cada miniatura é lida e enviada ao WhatsApp uma vez
// por ligação, em vez de repetir uploads sempre que alguém pede o menu.
const carouselImageCache = new WeakMap();
const IMAGE_CACHE_TTL_MS = Math.max(5 * 60 * 1000, Number(process.env.CAROUSEL_IMAGE_CACHE_TTL_MS) || 6 * 60 * 60 * 1000);
const MAX_CAROUSEL_IMAGE_BYTES = Math.max(32 * 1024, Number(process.env.CAROUSEL_IMAGE_MAX_KB) || 180) * 1024;

function socketImageCache(sock) {
    let cache = carouselImageCache.get(sock);
    if (!cache) {
        cache = new Map();
        carouselImageCache.set(sock, cache);
    }
    return cache;
}

async function getCarouselImage(sock, mediaType) {
    if (!sock || typeof sock !== "object" || typeof sock.waUploadToServer !== "function") return null;
    const media = resolveMenuMedia(mediaType);
    if (!media || media.kind !== "image") return null;

    let info;
    try { info = fs.statSync(media.path); } catch { return null; }
    if (!info.isFile() || info.size <= 0 || info.size > MAX_CAROUSEL_IMAGE_BYTES) {
        console.warn("[MENU] Miniatura ignorada por tamanho ou estado inválido:", mediaType);
        return null;
    }

    const cache = socketImageCache(sock);
    const cached = cache.get(media.path);
    if (cached && cached.expiresAt > Date.now()) {
        try { return await cached.promise; } catch { cache.delete(media.path); }
    }

    const promise = (async () => {
        const buffer = fs.readFileSync(media.path);
        const payload = await generateWAMessageContent(
            { image: buffer },
            { upload: sock.waUploadToServer }
        );
        if (!payload?.imageMessage) throw new Error("Upload da miniatura não devolveu imageMessage.");
        return payload.imageMessage;
    })();

    cache.set(media.path, { promise, expiresAt: Date.now() + IMAGE_CACHE_TTL_MS });
    try {
        const imageMessage = await promise;
        // Máximo de 12 imagens por ligação; mantém a cache previsível em RAM.
        if (cache.size > 12) cache.delete(cache.keys().next().value);
        cache.set(media.path, { promise: Promise.resolve(imageMessage), expiresAt: Date.now() + IMAGE_CACHE_TTL_MS });
        return imageMessage;
    } catch (error) {
        cache.delete(media.path);
        console.warn("[MENU] Não foi possível preparar a imagem do cartão:", error?.message || error);
        return null;
    }
}

async function mapWithConcurrency(items, concurrency, worker) {
    const results = new Array(items.length);
    let nextIndex = 0;
    async function runWorker() {
        while (true) {
            const index = nextIndex++;
            if (index >= items.length) return;
            results[index] = await worker(items[index], index);
        }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runWorker));
    return results;
}

/*
============================================================
URSINHO X BOT V2
MENU INTERATIVO
Baileys 7.0.0-rc14

Suporte:
- Botões Native Flow
- Carrossel
============================================================
*/

/*
============================================================
CRIAR BOTÃO
============================================================
*/
function createButton(name, params = {}) {
    return proto.Message
        .InteractiveMessage
        .NativeFlowMessage
        .NativeFlowButton
        .create({
            name,
            buttonParamsJson: JSON.stringify(params)
        });
}

/*
============================================================
GERAR INTERACTIVE MESSAGE
============================================================
*/
function createInteractiveMessage({
    header = null,
    body = "",
    footer = "",
    buttons = [],
    carousel = null
} = {}) {
    const messageData = {};

    /*
    --------------------------------------------------------
    HEADER
    --------------------------------------------------------
    */
    if (header) {
        messageData.header =
            proto.Message.InteractiveMessage.Header.create({
                title: header.title || "",
                subtitle: header.subtitle || "",
                hasMediaAttachment:
                    header.hasMediaAttachment || false
            });
    }

    /*
    --------------------------------------------------------
    BODY
    --------------------------------------------------------
    */
    messageData.body =
        proto.Message.InteractiveMessage.Body.create({
            text: String(body || "")
        });

    /*
    --------------------------------------------------------
    FOOTER
    --------------------------------------------------------
    */
    if (footer) {
        messageData.footer =
            proto.Message.InteractiveMessage.Footer.create({
                text: String(footer)
            });
    }

    /*
    --------------------------------------------------------
    BOTÕES
    --------------------------------------------------------
    */
    if (buttons.length) {
        const nativeButtons = buttons.map(button =>
            createButton(
                button.name || "quick_reply",
                button.params || {}
            )
        );

        messageData.nativeFlowMessage =
            proto.Message.InteractiveMessage
                .NativeFlowMessage
                .create({
                    buttons: nativeButtons,
                    messageVersion: 1
                });
    }

    /*
    --------------------------------------------------------
    CARROSSEL
    --------------------------------------------------------
    */
    if (carousel) {
        messageData.carouselMessage =
            proto.Message.InteractiveMessage
                .CarouselMessage
                .create({
                    cards: carousel.cards || [],
                    messageVersion: 1,
                    carouselCardType: 1
                });
    }

    return proto.Message.InteractiveMessage.create(
        messageData
    );
}

/*
============================================================
ENVIAR MENSAGEM INTERATIVA
============================================================
*/
async function relayInteractiveMessage(
    sock,
    chat,
    interactiveMessage,
    quoted = null
) {
    const message = generateWAMessageFromContent(
        chat,
        {
            viewOnceMessage: {
                message: {
                    interactiveMessage
                }
            }
        },
        {
            userJid: sock.user?.id,
            quoted
        }
    );

    console.log("================================");
    console.log("📤 ENVIANDO INTERACTIVE MESSAGE");
    console.log("Chat:", chat);
    console.log("Message ID:", message.key?.id);
    console.log(
        "Cards:",
        interactiveMessage.carouselMessage?.cards?.length || 0
    );

    const additionalNodes = [
        {
            tag: "biz",
            attrs: {},
            content: [
                {
                    tag: "interactive",
                    attrs: {
                        type: "native_flow",
                        v: "1"
                    },
                    content: [
                        {
                            tag: "native_flow",
                            attrs: {
                                v: "9",
                                name: "mixed"
                            }
                        }
                    ]
                }
            ]
        }
    ];

    if (!isJidGroup(chat)) {
        additionalNodes.push({
            tag: "bot",
            attrs: {
                biz_bot: "1"
            }
        });
    }

    try {
        const result = await sock.relayMessage(
            chat,
            message.message,
            {
                messageId: message.key.id,
                additionalNodes
            }
        );

        console.log("📨 relayMessage retornou:", result);
        console.log("✅ InteractiveMessage enviado.");
    } catch (error) {
        console.error("❌ ERRO NO relayMessage:");
        console.error(error?.message || error);
        console.error(error?.stack);
        throw error;
    }

    return message;
}

/*
============================================================
ENVIAR BOTÕES
============================================================
*/
async function sendButtons(
    sock,
    chat,
    options = {},
    quoted = null
) {
    const {
        title = "",
        subtitle = "",
        text = "",
        footer = "",
        buttons = []
    } = options;

    const interactiveMessage =
        createInteractiveMessage({
            header: {
                title,
                subtitle,
                hasMediaAttachment: false
            },
            body: text,
            footer,
            buttons
        });

    console.log(
        "🎛️ INTERACTIVE BUTTONS"
    );

    console.log(
        "Botões:",
        buttons.length
    );

    return await relayInteractiveMessage(
        sock,
        chat,
        interactiveMessage,
        quoted
    );
}

/*
============================================================
CRIAR CARD DO CARROSSEL
============================================================
*/
async function createCarouselCard(sock, card = {}) {
    const buttons = (Array.isArray(card.buttons) ? card.buttons : [])
        .slice(0, 3)
        .map((button) => createButton(
            button.name || "quick_reply",
            button.params || {}
        ));

    const imageMessage = await getCarouselImage(sock, card.mediaType || card.type);
    const headerFields = {
        title: String(card.title || "").slice(0, 80),
        subtitle: String(card.subtitle || "").slice(0, 100),
        hasMediaAttachment: Boolean(imageMessage)
    };
    if (imageMessage) headerFields.imageMessage = imageMessage;

    return proto.Message.InteractiveMessage.create({
        header: proto.Message.InteractiveMessage.Header.create(headerFields),
        body: proto.Message.InteractiveMessage.Body.create({
            text: String(card.text || "").slice(0, 500)
        }),
        footer: proto.Message.InteractiveMessage.Footer.create({
            text: String(card.footer || "").slice(0, 120)
        }),
        nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
            buttons,
            messageVersion: 1
        })
    });
}

/*
============================================================
ENVIAR CARROSSEL
============================================================
*/
async function sendCarousel(
    sock,
    chat,
    options = {},
    quoted = null
) {
    const {
        text = "",
        footer = "",
        cards = []
    } = options;

    /*
    --------------------------------------------------------
    CRIAR CARDS
    --------------------------------------------------------
    */
    // Máximo 8 cartões e 2 uploads simultâneos. As imagens ficam em cache
    // na ligação WhatsApp; não há downloads externos nem conversões em runtime.
    const carouselCards = await mapWithConcurrency(
        cards.slice(0, 8),
        2,
        (card) => createCarouselCard(sock, card)
    );

    /*
    --------------------------------------------------------
    INTERACTIVE CAROUSEL
    --------------------------------------------------------
    */
    const interactiveMessage =
        proto.Message.InteractiveMessage.create({
            body:
                proto.Message.InteractiveMessage
                    .Body
                    .create({
                        text
                    }),

            footer:
                proto.Message.InteractiveMessage
                    .Footer
                    .create({
                        text: footer
                    }),

            carouselMessage:
                proto.Message.InteractiveMessage
                    .CarouselMessage
                    .create({
                        cards: carouselCards,
                        messageVersion: 1,
                        carouselCardType: 1
                    })
        });

    /*
    --------------------------------------------------------
    LOG
    --------------------------------------------------------
    */
    console.log(
        "================================"
    );

    console.log(
        "🎠 CARROSSEL"
    );

    console.log(
        "Chat:",
        chat
    );

    console.log(
        "Cards:",
        carouselCards.length
    );

    /*
    --------------------------------------------------------
    ENVIAR
    --------------------------------------------------------
    */
    return await relayInteractiveMessage(
        sock,
        chat,
        interactiveMessage,
        quoted
    );
}

/*
============================================================
EXPORTS
============================================================
*/
module.exports = {
    createButton,
    createInteractiveMessage,
    sendButtons,
    sendCarousel
};
