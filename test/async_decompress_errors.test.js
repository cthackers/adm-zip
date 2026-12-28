"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const { STORED, DEFLATED, craftZip, collectCalls } = require("./helpers");

// Regression test for CVE-2026-144590 (issue #592):
// on the async path, a STORED entry with a bad CRC and an entry with an unsupported
// compression method reported the error through the callback and then threw it as
// well. Once a previous entry had moved extraction to a later tick, nothing could
// catch that throw and a tiny archive terminated the host process.

const UNSUPPORTED = 99;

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

    for (const content of ["", "hello"]) {
        it(`a callback that throws is not called again, ${content ? "stored" : "empty"} entry`, () => {
            const entry = new Zip(craftZip([{ name: "a.txt", content, method: STORED }])).getEntry("a.txt");
            const calls = [];
            const callback = (...args) => {
                calls.push(args);
                throw new Error("from the callback");
            };
            expect(() => entry.getDataAsync(callback)).to.throw("from the callback");
            expect(calls).to.eql([[Buffer.from(content)]]);
        });
    }
});
