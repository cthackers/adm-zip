"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const { STORED, DEFLATED, craftZip } = require("./helpers");

// Many entries could use the same compressed data, so that an archive of a few KB
// unpacked to far more than compression allows.

const CENTRAL = Buffer.from("PK\x01\x02");
const names = (zip) => zip.getEntries().map((entry) => entry.entryName);

// adds to the compressed size in the central directory, which is the one that is used
function growFirstEntry(archive, bytes) {
    const data = Buffer.from(archive);
    const position = data.indexOf(CENTRAL) + 20;
    data.writeUInt32LE(data.readUInt32LE(position) + bytes, position);
    return data;
}

describe("archives with overlapping entries", () => {
    const error = /overlaps other data in the archive/;
    const two = [
        { name: "a.txt", content: "first", method: STORED },
        { name: "b.txt", content: "second", method: STORED }
    ];
    const secondLength = 30 + 5 + 6; // local header, name and data
    const bomb = craftZip(Array.from({ length: 64 }, (_, i) => ({ name: `${i}.txt`, content: "a".repeat(10000), method: DEFLATED, offset: 0 })));

    const overlapping = {
        "entries with the same local header": bomb,
        "an entry that contains another one": growFirstEntry(craftZip(two), secondLength),
        "an entry that ends inside of another one": growFirstEntry(craftZip(two), 1),
        "data that reaches into the central directory": growFirstEntry(craftZip(two.slice(0, 1)), 1),
        "empty entries with the same local header": craftZip(["a", "b"].map((name) => ({ name, content: "", method: STORED, offset: 0 })))
    };

    for (const [title, archive] of Object.entries(overlapping)) {
        it(`rejects ${title}`, () => {
            const zip = new Zip(archive);
            for (let i = 0; i < 2; i++) expect(() => zip.getEntries()).to.throw(error);
            expect(() => new Zip(archive, { readEntries: true })).to.throw(error);
        });
    }

    it("extracts nothing", async () => {
        const target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-overlap-"));
        try {
            expect(() => new Zip(bomb).extractAllTo(target, true)).to.throw(error);
            expect(() => new Zip(bomb).extractEntryTo("1.txt", target)).to.throw(error);
            const err = await new Zip(bomb).extractAllToAsync(target, true).then(
                () => null,
                (e) => e
            );
            expect(err).to.be.an("error").with.property("message").that.matches(error);
            expect(fs.readdirSync(target)).to.eql([]);
        } finally {
            fs.rmSync(target, { recursive: true, force: true });
        }
    });

    it("still reads entries that directly follow each other", () => {
        const zip = new Zip(craftZip(two));
        expect(two.map(({ name }) => zip.readAsText(name))).to.eql(["first", "second"]);
    });

    it("still reads entries that are listed in another order than stored", () => {
        const archive = craftZip(two);
        const directory = archive.indexOf(CENTRAL);
        const length = 46 + 5;
        const reordered = Buffer.concat([
            archive.slice(0, directory),
            archive.slice(directory + length, directory + 2 * length),
            archive.slice(directory, directory + length),
            archive.slice(directory + 2 * length)
        ]);
        const zip = new Zip(reordered, { noSort: true });
        expect(names(zip)).to.eql(["b.txt", "a.txt"]);
        expect(two.map(({ name }) => zip.readAsText(name))).to.eql(["first", "second"]);
    });

    it("still reads the other entries when one has a wrong offset", () => {
        const zip = new Zip(craftZip([two[0], { ...two[1], offset: 3 }]));
        expect(zip.readAsText("a.txt")).to.equal("first");
        expect(() => zip.readFile("b.txt")).to.throw(/Invalid LOC header/);
    });

    it("still reads archives after adding, removing and saving", async () => {
        const zip = new Zip(craftZip(two));
        for (let i = 0; i < 3; i++) {
            zip.addFile(`${i}.txt`, Buffer.from("same content"));
            zip.deleteFile("a.txt");
            const saved = i % 2 ? zip.toBuffer() : await zip.toBufferPromise();
            expect(names(new Zip(saved))).to.have.members(names(zip));
            expect(new Zip(saved).readAsText("b.txt")).to.equal("second");
        }
    });
});
