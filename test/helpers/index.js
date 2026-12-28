"use strict";

const zlib = require("zlib");
const Utils = require("../../util");

const STORED = 0;
const DEFLATED = 8;

// Builds an archive byte by byte, for malformed or hostile input that adm-zip itself
// would normalise or refuse to write.
function craftZip(entries) {
    const locals = [];
    const centrals = [];
    let offset = 0;

    for (const { name, content, method, crc, mode, offset: declaredOffset } of entries) {
        const nameBuf = Buffer.from(name);
        const raw = Buffer.from(content);
        const data = method === DEFLATED ? zlib.deflateRawSync(raw) : raw;
        const checksum = crc === undefined ? Utils.crc32(raw) : crc;

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(checksum, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        locals.push(local, nameBuf, data);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(method, 10);
        central.writeUInt32LE(checksum, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(raw.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt32LE(((mode || 0) << 16) >>> 0, 38);
        central.writeUInt32LE(declaredOffset === undefined ? offset : declaredOffset, 42);
        centrals.push(central, nameBuf);

        offset += local.length + nameBuf.length + data.length;
    }

    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, directory, end]);
}

// Collects every callback invocation, leaving time for a wrongly repeated one. An
// exception thrown on a later tick is reported by mocha as a failure of the test.
function collectCalls(start) {
    return new Promise((resolve, reject) => {
        const calls = [];
        try {
            start((...args) => {
                calls.push(args);
                if (calls.length === 1) setTimeout(() => resolve(calls), 50);
            });
        } catch (err) {
            reject(new Error("threw instead of only using the callback: " + err.message));
        }
    });
}

module.exports = { STORED, DEFLATED, craftZip, collectCalls };
