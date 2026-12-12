"use strict";

const owner = String(process.env.OWNER || "").replace(/\D/g, "");
const prefix = String(process.env.PREFIX || ".").trim().slice(0, 8) || ".";

module.exports = {
  BOT_NAME: String(process.env.BOT_NAME || "URSINHO X BOT V2").trim(),
  OWNER_NUMBER: owner,
  OWNER_LID: String(process.env.OWNER_LID || "").trim(),
  PREFIX: prefix,
  CHANNEL_URL: String(process.env.CHANNEL_URL || "https://whatsapp.com/channel/0029VbDAE4l8aKvLAgqTiw46").trim(),
  VERSION: "2.1.1",
  MODE: "public",
  IGNORE_OLD_MESSAGES: 15,
  DEBUG: false,
};
