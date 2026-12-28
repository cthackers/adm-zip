"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const Utils = require("../util");
const { STORED, craftZip } = require("./helpers");

// Two entries that are written to the same file let an archive show one content to
// getEntry() and put another one on disk. Identical names were already rejected
// (GHSA-p634-w6r4-rjp2), but not different spellings of the same path, and a rejected
// archive was accepted when the same instance was used again.

const DUPLICATE = /Duplicate entry name/;
const open = (...files) => new Zip(craftZip(files.map(([name, content]) => ({ name, content, method: STORED }))));
const names = (zip) => zip.getEntries().map((e) => e.entryName);

describe("entries that resolve to the same file", () => {
    for (const alias of ["./a.txt", "/a.txt", "\\a.txt", "x/../a.txt", "../a.txt", ".//a.txt", "x\\..\\a.txt", "a.txt/."]) {
        it(`rejects ${JSON.stringify(alias)} together with "a.txt", in any order`, () => {
            expect(() => open(["a.txt", "1"], [alias, "2"]).getEntries()).to.throw(DUPLICATE);
            expect(() => open([alias, "1"], ["a.txt", "2"]).getEntry("a.txt")).to.throw(DUPLICATE);
        });
    }

    it("rejects them in subfolders", () => {
        expect(() => open(["dir/a.txt", "1"], ["dir//a.txt", "2"]).getEntries()).to.throw(DUPLICATE);
        expect(() => open(["dir/a.txt", "1"], ["dir\\a.txt", "2"]).getEntries()).to.throw(DUPLICATE);
    });

    it("accepts names that only look similar", () => {
        const list = ["a.txt", "A.txt", "dir/a.txt", "a.txt.bak", " a.txt", "...", "..a", "__proto__", "constructor"];
        expect(names(open(...list.map((n) => [n, n])))).to.eql(list);
    });

    it("accepts folders spelled in different ways, they have no content", () => {
        expect(names(open(["./", ""], ["/", ""], ["dir/", ""], ["./dir/", ""], ["dir/a.txt", "1"]))).to.have.lengthOf(5);
    });

    it("accepts a single entry with an unusual name", () => {
        const zip = open(["./a.txt", "1"], ["x/../b.txt", "2"]);
        expect(names(zip)).to.eql(["./a.txt", "x/../b.txt"]);
        expect(names(new Zip(zip.toBuffer()))).to.have.members(["./a.txt", "x/../b.txt"]);
    });

    it("keeps rejecting the archive when the same instance is used again", () => {
        const target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-duplicate-"));
        try {
            for (const second of ["a.txt", "./a.txt"]) {
                const zip = open(["a.txt", "1"], [second, "2"], ["b.txt", "3"]);
                for (let i = 0; i < 2; i++) {
                    expect(() => zip.getEntries()).to.throw(DUPLICATE);
                    expect(() => zip.getEntry("a.txt")).to.throw(DUPLICATE);
                    expect(() => zip.extractAllTo(target, true)).to.throw(DUPLICATE);
                    expect(() => zip.toBuffer()).to.throw(DUPLICATE);
                }
            }
            expect(fs.readdirSync(target)).to.eql([]);
        } finally {
            fs.rmSync(target, { recursive: true, force: true });
        }
    });

    it("addFile replaces an entry that resolves to the same file", () => {
        const zip = open(["./a.txt", "old"], ["b.txt", "b"]);
        zip.addFile("a.txt", Buffer.from("new"));
        const saved = new Zip(zip.toBuffer());
        expect(names(saved)).to.eql(["a.txt", "b.txt"]);
        expect(saved.readAsText("a.txt")).to.equal("new");
    });
});

describe("Utils.zipnamefix", () => {
    it("resolves names like path.posix.normalize", () => {
        const cases = {
            "a/./b": "a/b",
            "a//b": "a/b",
            "a/../b": "b",
            "../../a": "a",
            "/a": "a",
            "a\\b\\": "a/b/",
            "a/.": "a",
            "a/./": "a/",
            "a/..": "./",
            "/": "./",
            "": "",
            "...": "...",
            "a/..b": "a/..b"
        };
        for (const [name, expected] of Object.entries(cases)) expect(Utils.zipnamefix(name), JSON.stringify(name)).to.equal(expected);
    });
});
