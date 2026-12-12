const {
    generateWAMessageFromContent,
    proto,
    isJidGroup
} = require("@whiskeysockets/baileys");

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
function createCarouselCard(card = {}) {
    const buttons = (Array.isArray(card.buttons) ? card.buttons : [])
        .slice(0, 3)
        .map((button) => createButton(
            button.name || "quick_reply",
            button.params || {}
        ));

    // Perfil leve: os cartões são apenas texto + botões.
    // Não descarrega imagens, não lê vídeos do disco e não faz uploads
    // de multimédia durante a construção do carrossel.
    const header = proto.Message.InteractiveMessage.Header.create({
        title: String(card.title || "").slice(0, 80),
        subtitle: String(card.subtitle || "").slice(0, 100),
        hasMediaAttachment: false
    });

    return proto.Message.InteractiveMessage.create({
        header,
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
    const carouselCards = cards
        .slice(0, 8)
        .map((card) => createCarouselCard(card));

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
