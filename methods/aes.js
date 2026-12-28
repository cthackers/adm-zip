"use strict";

// WinZip AES encryption, https://www.winzip.com/en/support/aes-encryption/
// An encrypted file consists of the salt, two bytes to check the password, the encrypted
// data and an authentication code.

// eslint-disable-next-line node/no-unsupported-features/node-builtins
const { createCipheriv, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } = require("crypto");
const Errors = require("../util/errors");

const ITERATIONS = 1000;
const CHECK_LENGTH = 2;
const CODE_LENGTH = 10;
const BLOCK = 16;
const CHUNK = 0x10000;
const MAX_UPDATE = 0x40000000;

function deriveKeys(/*String, Buffer*/ pwd, /*Buffer*/ salt, /*Number*/ keyLength) {
    const keys = pbkdf2Sync(pwd, salt, ITERATIONS, 2 * keyLength + CHECK_LENGTH, "sha1");
    return {
        encryption: keys.slice(0, keyLength),
        authentication: keys.slice(keyLength, 2 * keyLength),
        check: keys.slice(2 * keyLength)
    };
}

// AES in counter mode. The counter is little-endian and starts at 1, the CTR mode of Node
// is big-endian. So encrypt the counters, and combine the result with the data. Encrypting
// and decrypting are the same.
function applyKeyStream(/*Buffer*/ data, /*Buffer*/ key) {
    const cipher = createCipheriv(`aes-${key.length * 8}-ecb`, key, null).setAutoPadding(false);
    const counters = Buffer.alloc(CHUNK);
    // whole words are a lot faster than single bytes, but have to be aligned
    const words = new Uint32Array(Math.ceil(data.length / 4));
    const result = Buffer.from(words.buffer, 0, data.length);
    data.copy(result);

    const stream = new Uint32Array(CHUNK / 4);
    const streamBytes = Buffer.from(stream.buffer);
    let counter = 1;
    for (let start = 0; start < words.length; start += stream.length) {
        const count = Math.min(stream.length, words.length - start);
        const used = Math.ceil((count * 4) / BLOCK) * BLOCK;
        for (let i = 0; i < used; i += BLOCK) counters.writeUInt32LE(counter++, i);
        cipher.update(counters.slice(0, used)).copy(streamBytes);
        for (let i = 0; i < count; i++) words[start + i] ^= stream[i];
    }
    return result;
}

function authenticate(/*Buffer*/ encrypted, /*Buffer*/ key) {
    const hmac = createHmac("sha1", key);
    // Node does not accept 2 GB or more at once. In Node 25.2 slice() sometimes returns an
    // empty part of such a large buffer.
    for (let i = 0; i < encrypted.length; i += MAX_UPDATE) {
        hmac.update(new Uint8Array(encrypted.buffer, encrypted.byteOffset + i, Math.min(MAX_UPDATE, encrypted.length - i)));
    }
    return hmac.digest().slice(0, CODE_LENGTH);
}

/**
 * @param {Buffer} data
 * @param {number} strength 1, 2 or 3 for keys with 128, 192 or 256 bits
 * @param {string|Buffer} pwd
 * @returns {Buffer}
 */
function decrypt(data, strength, pwd) {
    const keyLength = 8 + strength * 8;
    const saltLength = keyLength / 2;
    const start = saltLength + CHECK_LENGTH;
    const end = data.length - CODE_LENGTH;
    if (end < start) throw Errors.DAMAGED_ENCRYPTION();

    const keys = deriveKeys(pwd, data.slice(0, saltLength), keyLength);
    if (!timingSafeEqual(keys.check, data.slice(saltLength, start))) throw Errors.WRONG_PASSWORD();

    // one of 65536 wrong passwords gets here
    const encrypted = data.slice(start, end);
    if (!timingSafeEqual(authenticate(encrypted, keys.authentication), data.slice(end))) throw Errors.DAMAGED_ENCRYPTION();

    return applyKeyStream(encrypted, keys.encryption);
}

/**
 * @param {Buffer} data
 * @param {number} strength 1, 2 or 3 for keys with 128, 192 or 256 bits
 * @param {string|Buffer} pwd
 * @returns {Buffer}
 */
function encrypt(data, strength, pwd) {
    const keyLength = 8 + strength * 8;
    // files with the same salt would have the same key stream, which reveals their content
    const salt = randomBytes(keyLength / 2);
    const keys = deriveKeys(pwd, salt, keyLength);
    const encrypted = applyKeyStream(data, keys.encryption);
    return Buffer.concat([salt, keys.check, encrypted, authenticate(encrypted, keys.authentication)]);
}

module.exports = { decrypt, encrypt };
