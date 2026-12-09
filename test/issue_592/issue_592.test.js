"use strict";

// Issue 592: https://github.com/cthackers/adm-zip/issues/592
// decompress() in STORED/unknown-method async paths called the callback with
// an error, then unconditionally threw the same error. The throw escaped the
// try/catch that guards getCompressedDataFromZip(), propagated out of
// extractAllToAsync(), and crashed the Node.js process (CVE-2026-144590).
//
// The fix adds `return` before each async callback call so the throw is only
// reached on the synchronous path.

const assert = require("assert");
const path = require("path");
const fs = require("fs");
const Zip = require("../../adm-zip");

const OUT = path.join(__dirname, "out");

const u16 = (n) => {
    const b = Buffer.alloc(2);
    b.writeUInt16LE(n >>> 0);
    return b;
};
const u32 = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(n >>> 0);
    return b;
};

function craftEntry(name, method, content, crc) {
    const nameBuf = Buffer.from(name);
    const lfh = Buffer.concat([
        u32(0x04034b50), u16(20), u16(0), u16(method),
        u16(0), u16(0),
        u32(crc >>> 0), u32(content.length), u32(content.length),
        u16(nameBuf.length), u16(0),
        nameBuf, content
    ]);
    const cdOffset = lfh.length;
    const cd = Buffer.concat([
        u32(0x02014b50), u16(20), u16(20), u16(0), u16(method),
        u16(0), u16(0),
        u32(crc >>> 0), u32(content.length), u32(content.length),
        u16(nameBuf.length), u16(0), u16(0), u16(0), u16(0),
        u32(0), u32(0),
        nameBuf
    ]);
    const eocd = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(1), u16(1), u32(cd.length), u32(cdOffset), u16(0)]);
    return Buffer.concat([lfh, cd, eocd]);
}

describe("ADM-ZIP - Issue 592 - uncaught exception in extractAllToAsync on bad entries", () => {
    afterEach(() => fs.rmSync(OUT, { recursive: true, force: true }));

    it("STORED entry with bad CRC: extractAllToAsync calls back with error, does not throw", (done) => {
        const buf = craftEntry("bad_crc.bin", 0 /* STORED */, Buffer.from("hello"), 0 /* bad crc */);
        const zip = new Zip(buf);
        zip.extractAllToAsync(OUT, true, false, (err) => {
            assert.ok(err);
            done();
        });
    });

    it("unknown-method entry: extractAllToAsync calls back with error, does not throw", (done) => {
        const buf = craftEntry("unknown.bin", 99, Buffer.from("data"), 0);
        const zip = new Zip(buf);
        zip.extractAllToAsync(OUT, true, false, (err) => {
            assert.ok(err);
            done();
        });
    });
});
