"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const Zip = require("../adm-zip");
const Utils = require("../util");

// Regression test for CVE-2026-144590 (issue #592):
// on the async path, a STORED entry with a bad CRC and an entry with an unsupported
// compression method reported the error through the callback and then threw it as
// well. Once a previous entry had moved extraction to a later tick, nothing could
// catch that throw and a tiny archive terminated the host process.

const STORED = 0;
const DEFLATED = 8;
const UNSUPPORTED = 99;

function craftZip(entries) {
    const locals = [];
    const centrals = [];
    let offset = 0;

    for (const { name, content, method, crc } of entries) {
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
        central.writeUInt32LE(offset, 42);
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

describe("async decompression errors - CVE-2026-144590", () => {
    let target;

    beforeEach(() => {
        target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-async-errors-"));
    });

    afterEach(() => fs.rmSync(target, { recursive: true, force: true }));

    const cases = [
        { title: "STORED entry with a bad CRC", entry: { name: "bad.bin", content: "hello", method: STORED, crc: 1 }, error: /CRC32/, data: "hello" },
        { title: "unsupported compression method", entry: { name: "bad.bin", content: "hello", method: UNSUPPORTED }, error: /compression method/, data: "" }
    ];

    for (const { title, entry, error, data } of cases) {
        describe(title, () => {
            const open = () => new Zip(craftZip([entry]));

            const readers = {
                getDataAsync: (cb) => open().getEntry(entry.name).getDataAsync(cb),
                readFileAsync: (cb) => open().readFileAsync(entry.name, cb),
                readAsTextAsync: (cb) => open().readAsTextAsync(entry.name, cb)
            };

            for (const [name, read] of Object.entries(readers)) {
                it(`${name} reports the error once, through the callback`, async () => {
                    const calls = await collectCalls(read);
                    expect(calls).to.have.lengthOf(1);
                    expect(calls[0][0].toString()).to.equal(data);
                    expect(calls[0][1]).to.be.an("error").with.property("message").that.matches(error);
                });
            }

            it("extractAllToAsync reports the error once and writes nothing", async () => {
                const calls = await collectCalls((cb) => open().extractAllToAsync(target, true, false, cb));
                expect(calls).to.have.lengthOf(1);
                expect(calls[0][0]).to.be.an("error").with.property("message").that.matches(error);
                expect(fs.readdirSync(target)).to.eql([]);
            });

            it("extractAllToAsync reports the error when it occurs on a later tick", async () => {
                const good = { name: "good.txt", content: "good", method: DEFLATED };
                const zip = new Zip(craftZip([good, entry]));
                const calls = await collectCalls((cb) => zip.extractAllToAsync(target, true, false, cb));
                expect(calls).to.have.lengthOf(1);
                expect(calls[0][0]).to.be.an("error").with.property("message").that.matches(error);
                expect(fs.readdirSync(target)).to.eql(["good.txt"]);
            });

            it("extractAllToAsync rejects its promise when it occurs on a later tick", async () => {
                const good = { name: "good.txt", content: "good", method: DEFLATED };
                const zip = new Zip(craftZip([good, entry]));
                const err = await zip.extractAllToAsync(target, true).then(
                    () => null,
                    (e) => e
                );
                expect(err).to.be.an("error").with.property("message").that.matches(error);
            });

            it("getData still throws", () => {
                expect(() => open().getEntry(entry.name).getData()).to.throw(error);
            });
        });
    }
});
