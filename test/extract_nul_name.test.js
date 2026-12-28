"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const { STORED, DEFLATED, craftZip, collectCalls } = require("./helpers");

// A NUL byte in an entry name makes Node's fs functions throw synchronously, even the
// callback ones. extractAllToAsync hit that on a later tick, where nothing could catch
// it, so a tiny archive terminated the host process.

describe("extracting an entry with a NUL byte in its name", () => {
    let target;

    beforeEach(() => {
        target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-nul-name-"));
    });

    afterEach(() => fs.rmSync(target, { recursive: true, force: true }));

    const error = /Invalid filename/;
    const good = { name: "good.txt", content: "good", method: DEFLATED };
    const cases = {
        "STORED entry": { name: "a\0b.txt", content: "data", method: STORED },
        "DEFLATED entry": { name: "a\0b.txt", content: "data", method: DEFLATED },
        "empty entry": { name: "a\0b.txt", content: "", method: STORED },
        "NUL byte in a folder name": { name: "a\0b/c.txt", content: "data", method: DEFLATED }
    };

    for (const [title, entry] of Object.entries(cases)) {
        describe(title, () => {
            it("extractAllToAsync reports the error once, through the callback", async () => {
                const zip = new Zip(craftZip([good, entry]));
                const calls = await collectCalls((cb) => zip.extractAllToAsync(target, true, false, cb));
                expect(calls).to.have.lengthOf(1);
                expect(calls[0][0]).to.be.an("error").with.property("message").that.matches(error);
                expect(fs.readdirSync(target)).to.eql(["good.txt"]);
            });

            it("extractAllToAsync rejects its promise", async () => {
                const err = await new Zip(craftZip([good, entry])).extractAllToAsync(target, true).then(
                    () => null,
                    (e) => e
                );
                expect(err).to.be.an("error").with.property("message").that.matches(error);
            });

            it("extractAllTo throws", () => {
                expect(() => new Zip(craftZip([entry])).extractAllTo(target, true)).to.throw(error);
                expect(fs.readdirSync(target)).to.eql([]);
            });

            it("extractEntryTo throws", () => {
                const zip = new Zip(craftZip([entry]));
                expect(() => zip.extractEntryTo(entry.name, target, true, true)).to.throw(error);
                expect(fs.readdirSync(target)).to.eql([]);
            });
        });
    }

    it("the entry can still be listed and read in memory", () => {
        const zip = new Zip(craftZip([cases["STORED entry"]]));
        expect(zip.getEntries().map((e) => e.entryName)).to.eql(["a\0b.txt"]);
        expect(zip.readAsText("a\0b.txt")).to.equal("data");
    });
});
