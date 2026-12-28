"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const Utils = require("../util");
const { STORED, DEFLATED, craftZip } = require("./helpers");

// On Windows "file.txt:name" is a hidden stream of file.txt (NTFS alternate data stream).
// Extracting such an entry changed existing files, also without overwrite.

const { isWin } = Utils;

describe("extracting an entry with a colon in its name", () => {
    let target, victim;

    beforeEach(() => {
        target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-colon-"));
        victim = path.join(target, "victim.txt");
        fs.writeFileSync(victim, "original");
    });

    afterEach(() => {
        Utils.isWin = isWin;
        fs.rmSync(target, { recursive: true, force: true });
    });

    const extract = {
        extractAllTo: async (zip, overwrite) => zip.extractAllTo(target, overwrite),
        extractAllToAsync: (zip, overwrite) => zip.extractAllToAsync(target, overwrite),
        extractEntryTo: async (zip, overwrite) => zip.getEntries().forEach((entry) => zip.extractEntryTo(entry, target, true, overwrite)),
        "extractEntryTo without the entry path": async (zip, overwrite) => zip.getEntries().forEach((entry) => zip.extractEntryTo(entry, target, false, overwrite)),
        "extractEntryTo with a file name": async (zip, overwrite) => zip.extractEntryTo(zip.getEntries()[0], target, true, overwrite, false, "victim.txt:renamed")
    };
    const failure = (promise) =>
        promise.then(
            () => null,
            (err) => err
        );

    // the decision only depends on the platform, so it can be tested everywhere
    describe("on Windows", () => {
        beforeEach(() => {
            Utils.isWin = true;
        });

        const names = ["victim.txt:hidden", "victim.txt:Zone.Identifier", "victim.txt::$DATA", "dir/new.txt:hidden"];
        for (const [method, run] of Object.entries(extract)) {
            for (const overwrite of [true, false]) {
                it(`${method} rejects it, overwrite ${overwrite}`, async () => {
                    for (const name of names) {
                        const err = await failure(run(new Zip(craftZip([{ name, content: "hidden", method: DEFLATED }])), overwrite));
                        expect(err, name)
                            .to.be.an("error")
                            .with.property("message")
                            .that.matches(/Invalid filename/);
                        expect(fs.readdirSync(target), name).to.eql(["victim.txt"]);
                        expect(fs.readFileSync(victim, "utf8"), name).to.equal("original");
                    }
                });
            }
        }

        it("folders are rejected as well", async () => {
            const zip = new Zip(
                craftZip([
                    { name: "dir:hidden/", content: "", method: STORED },
                    { name: "dir:hidden/a.txt", content: "a", method: STORED }
                ])
            );
            expect(await failure(extract.extractAllTo(zip, true))).to.be.an("error");
            expect(await failure(extract.extractAllToAsync(zip, true))).to.be.an("error");
            expect(() => zip.extractEntryTo("dir:hidden/", target, true, true)).to.throw(/Invalid filename/);
            expect(fs.readdirSync(target)).to.eql(["victim.txt"]);
        });

        it("the entry can still be listed and read", () => {
            const zip = new Zip(craftZip([{ name: "victim.txt:hidden", content: "hidden", method: DEFLATED }]));
            expect(zip.getEntries().map((entry) => entry.entryName)).to.eql(["victim.txt:hidden"]);
            expect(zip.readAsText("victim.txt:hidden")).to.equal("hidden");
        });
    });

    (isWin ? it : it.skip)("existing streams of a file stay as they are", async () => {
        const stream = victim + ":Zone.Identifier";
        fs.writeFileSync(stream, "[ZoneTransfer]\r\nZoneId=3\r\n");
        const archive = craftZip([{ name: "victim.txt:Zone.Identifier", content: "[ZoneTransfer]\r\nZoneId=0\r\n", method: STORED }]);
        for (const run of Object.values(extract)) {
            expect(await failure(run(new Zip(archive), true))).to.be.an("error");
            expect(fs.readFileSync(stream, "utf8")).to.contain("ZoneId=3");
            expect(fs.existsSync(victim + ":renamed")).to.equal(false);
        }
    });

    (isWin ? it.skip : it)("it is an ordinary file name on other systems", async () => {
        for (const method of ["extractAllTo", "extractAllToAsync", "extractEntryTo"]) {
            await extract[method](new Zip(craftZip([{ name: "notes 12:30.txt", content: method, method: STORED }])), true);
            expect(fs.readFileSync(path.join(target, "notes 12:30.txt"), "utf8")).to.equal(method);
        }
    });
});
