"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const Methods = require("../methods");
const { STORED, DEFLATED, craftZip } = require("./helpers");

// Unpacking stops at the size an entry declares, so an archive that honestly declares a
// huge size was unpacked completely, without any way to refuse it.

describe("option maxSize", () => {
    const archive = craftZip([
        { name: "a.txt", content: "a".repeat(600), method: DEFLATED },
        { name: "b.txt", content: "b".repeat(400), method: STORED }
    ]);
    const error = /larger than the allowed 999 bytes/;
    let target;

    beforeEach(() => {
        target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-max-size-"));
    });

    afterEach(() => fs.rmSync(target, { recursive: true, force: true }));

    const reads = {
        getEntries: (zip) => zip.getEntries(),
        getEntry: (zip) => zip.getEntry("a.txt"),
        readFile: (zip) => zip.readFile("a.txt"),
        readAsText: (zip) => zip.readAsText("a.txt"),
        extractAllTo: (zip) => zip.extractAllTo(target),
        extractAllToAsync: (zip) => zip.extractAllToAsync(target),
        extractEntryTo: (zip) => zip.extractEntryTo("a.txt", target),
        toBuffer: (zip) => zip.toBuffer()
    };

    for (const [name, read] of Object.entries(reads)) {
        it(`${name} refuses a larger archive before unpacking anything`, async () => {
            const { Inflater } = Methods;
            let unpacked = 0;
            Methods.Inflater = function (...args) {
                unpacked++;
                return new Inflater(...args);
            };
            try {
                const zip = new Zip(archive, { maxSize: 999 });
                for (let i = 0; i < 2; i++) {
                    const err = await new Promise((resolve) => resolve(read(zip))).then(
                        () => null,
                        (e) => e
                    );
                    expect(err).to.be.an("error").with.property("message").that.matches(error);
                }
            } finally {
                Methods.Inflater = Inflater;
            }
            expect(unpacked).to.equal(0);
            expect(fs.readdirSync(target)).to.eql([]);
        });

        it(`${name} works when the archive has exactly the allowed size`, async () => {
            await read(new Zip(archive, { maxSize: 1000 }));
        });
    }

    it("works for files and with readEntries", () => {
        const file = path.join(target, "archive.zip");
        fs.writeFileSync(file, archive);
        expect(() => new Zip(file, { maxSize: 999 }).getEntries()).to.throw(error);
        expect(() => new Zip(file, { maxSize: 999, readEntries: true })).to.throw(error);
        expect(() => new Zip({ input: archive, maxSize: 999 }).getEntries()).to.throw(error);
        expect(new Zip(file, { maxSize: 1000 }).getEntries()).to.have.lengthOf(2);
    });

    it("counts the real size of a stored entry that declares a smaller one", () => {
        const lying = Buffer.from(archive);
        const central = lying.lastIndexOf(Buffer.from("PK\x01\x02"));
        expect(lying.readUInt32LE(central + 24)).to.equal(400);
        lying.writeUInt32LE(0, central + 24);
        expect(() => new Zip(lying, { maxSize: 999 }).getEntries()).to.throw(error);
    });

    it("does not count files that are added", () => {
        for (const zip of [new Zip(archive, { maxSize: 1000 }), new Zip({ maxSize: 1000 })]) {
            zip.addFile("large.txt", Buffer.alloc(5000));
            for (let i = 0; i < 2; i++) {
                zip.toBuffer();
                expect(zip.readFile("large.txt")).to.have.lengthOf(5000);
            }
        }
    });

    it("there is no limit by default", () => {
        for (const options of [undefined, {}, { maxSize: undefined }, { maxSize: null }, { maxSize: Infinity }]) {
            expect(new Zip(archive, options).getEntries()).to.have.lengthOf(2);
        }
    });

    it("rejects values that are not a size", () => {
        for (const maxSize of ["100", "100MB", NaN, -1, true, {}]) {
            expect(() => new Zip(archive, { maxSize }), String(maxSize)).to.throw(/maxSize/);
        }
        expect(() => new Zip(archive, { maxSize: 0 }).getEntries()).to.throw(/larger than the allowed 0 bytes/);
    });
});

describe("unpacking an entry with a wrong size", () => {
    function declareSize(size) {
        const data = craftZip([{ name: "a.txt", content: "a".repeat(5000), method: DEFLATED }]);
        data.writeUInt32LE(size, data.lastIndexOf(Buffer.from("PK\x01\x02")) + 24);
        return data;
    }

    it("stops at a smaller size", async () => {
        const zip = new Zip(declareSize(10));
        expect(() => zip.readFile("a.txt")).to.throw();
        const err = await new Promise((resolve) => zip.readFileAsync("a.txt", (data, e) => resolve(e)));
        expect(err).to.be.an("error");
    });

    it("reads an entry that declares the largest possible size", async () => {
        const zip = new Zip(declareSize(0xfffffffe));
        expect(zip.readFile("a.txt")).to.have.lengthOf(5000);
        const data = await new Promise((resolve) => zip.readFileAsync("a.txt", resolve));
        expect(data).to.have.lengthOf(5000);
    });
});
