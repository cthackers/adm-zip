"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");
const { STORED, craftZip } = require("./helpers");

// Folders that have no entry of their own but contain other entries can be used like
// real ones. They used to be created up front, one full entry for every parent of every
// name, so a 64 KB archive with a single deeply nested name took seconds to open and
// close to a gigabyte of memory. They are now created when asked for.

const open = (...names) => new Zip(craftZip(names.map((name) => ({ name, content: name.endsWith("/") ? "" : name, method: STORED }))));
const names = (zip) => zip.getEntries().map((e) => e.entryName);

describe("implicit folders", () => {
    const sample = () => open("a/b/c.txt", "a/b/d.txt", "a/e/f/g.txt", "top.txt", "x/", "x/y/z.txt");

    it("opens a deeply nested name without expanding its parents", () => {
        const used = () => {
            const { heapUsed, external } = process.memoryUsage();
            return (heapUsed + external) / (1024 * 1024);
        };
        const name = "a/".repeat(32000) + "f";
        const zip = open(name);
        const before = used();
        expect(names(zip)).to.eql([name]);
        expect(used() - before, "memory growth in MB").to.be.below(100);
        expect(zip.getEntry("a/a/a/").isDirectory).to.equal(true);
        expect(zip.childCount("a/")).to.equal(32000);
    });

    it("are not listed or counted as entries", () => {
        const zip = sample();
        expect(names(zip)).to.have.lengthOf(6);
        expect(zip.getEntry("a/")).to.not.equal(null);
        expect(names(zip)).to.have.lengthOf(6);
        expect(zip.getEntryCount()).to.equal(6);
    });

    it("are found by name and always return the same entry", () => {
        const zip = sample();
        for (const name of ["a/", "a/b/", "a/e/", "a/e/f/", "x/y/"]) {
            const entry = zip.getEntry(name);
            expect(entry.entryName).to.equal(name);
            expect(entry.isDirectory).to.equal(true);
            expect(zip.getEntry(name)).to.equal(entry);
        }
    });

    it("are not found when nothing is inside them", () => {
        const zip = sample();
        for (const name of ["a", "nope/", "a/b/c.txt/", "a/b/c", "to/"]) expect(zip.getEntry(name)).to.equal(null);
    });

    it("childCount includes nested implicit folders", () => {
        const zip = sample();
        const counts = Object.fromEntries(["a/", "a/b/", "a/e/", "x/", "x/y/", "top.txt"].map((n) => [n, zip.childCount(n)]));
        expect(counts).to.eql({ "a/": 6, "a/b/": 2, "a/e/": 2, "x/": 2, "x/y/": 1, "top.txt": 0 });
    });

    it("deleteFile removes everything inside, including nested implicit folders", () => {
        const zip = sample();
        zip.deleteFile("a/");
        expect(names(zip)).to.eql(["top.txt", "x/", "x/y/z.txt"]);
        for (const name of ["a/", "a/b/", "a/e/f/"]) expect(zip.getEntry(name)).to.equal(null);
        zip.deleteFile("x/");
        expect(names(zip)).to.eql(["top.txt"]);
        expect(zip.getEntry("x/y/")).to.equal(null);
        expect(names(new Zip(zip.toBuffer()))).to.eql(["top.txt"]);
    });

    it("deleteFile without subfolders keeps the content", () => {
        const zip = sample();
        zip.deleteFile("a/", false);
        expect(names(zip)).to.have.lengthOf(6);
        expect(zip.getEntry("a/")).to.equal(null);
        expect(zip.getEntry("a/b/")).to.not.equal(null);
    });

    it("are still available after saving", () => {
        const zip = sample();
        zip.toBuffer();
        expect(zip.getEntry("a/b/").isDirectory).to.equal(true);
        expect(names(zip)).to.have.lengthOf(6);
    });

    it("addFile gives them an entry of their own", () => {
        const zip = sample();
        const children = ["a/", "a/e/"].map((name) => zip.childCount(name));
        zip.addFile("a/", Buffer.alloc(0), "comment", 0o700);
        zip.addFile("a/e/", Buffer.alloc(0));
        zip.addFile("a/e/", Buffer.alloc(0));
        expect(zip.getEntryCount()).to.equal(8);
        for (const current of [zip, new Zip(zip.toBuffer())]) {
            expect(names(current)).to.have.members([...names(sample()), "a/", "a/e/"]);
            expect(current.getEntry("a/").comment).to.equal("comment");
            expect((current.getEntry("a/").attr >>> 16) & 0o777).to.equal(0o700);
            expect(["a/", "a/e/"].map((name) => current.childCount(name))).to.eql(children);
        }
    });

    it("addFile gives them an entry of their own after they were deleted", () => {
        const zip = sample();
        zip.deleteFile("a/", false);
        zip.addFile("a/", Buffer.alloc(0));
        expect(names(new Zip(zip.toBuffer()))).to.have.members([...names(sample()), "a/"]);
    });
});
