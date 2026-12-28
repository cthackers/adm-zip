"use strict";

const { expect } = require("chai");
const path = require("path");
const Zip = require("../adm-zip");

// The byte that verifies the password of an encrypted entry is compared with the file
// time when flag bit 3 (data descriptor) is set, and with the crc otherwise. The bit was
// cleared when saving, so every password was refused afterwards, also by other tools.

const EXTSIG = 0x08074b50;

describe("saving an archive with encrypted entries", () => {
    const open = () => new Zip(path.join(__dirname, "assets", "issue-471-infozip-encrypted.zip"));
    const saves = { toBuffer: async (zip) => zip.toBuffer(), toBufferPromise: (zip) => zip.toBufferPromise() };
    const text = open().getEntry("dummy.txt").getData("secret").toString();

    for (const [name, save] of Object.entries(saves)) {
        it(`${name} keeps them readable, also when saved repeatedly`, async () => {
            let zip = open();
            // sorts before and after the encrypted entry, whose size has to be right
            zip.addFile("a.txt", Buffer.from("first"));
            zip.addFile("z.txt", Buffer.from("last"));
            for (let i = 0; i < 3; i++) {
                zip = new Zip(await save(zip));
                expect(zip.getEntries().map((e) => e.entryName)).to.eql(["a.txt", "dummy.txt", "z.txt"]);
                expect(zip.getEntry("dummy.txt").getData("secret").toString()).to.equal(text);
                expect(() => zip.getEntry("dummy.txt").getData("wrong")).to.throw(/Wrong Password/);
                expect(zip.readAsText("a.txt")).to.equal("first");
                expect(zip.readAsText("z.txt")).to.equal("last");
            }
        });

        it(`${name} writes the data descriptor announced by the flag`, async () => {
            const saved = await save(open());
            const { header } = new Zip(saved).getEntry("dummy.txt");
            expect(header.flags_desc).to.equal(true);
            expect(saved.readUInt16LE(6) & 8, "flag in the local header").to.equal(8);

            const position = 30 + saved.readUInt16LE(26) + saved.readUInt16LE(28) + header.compressedSize;
            const descriptor = [0, 4, 8, 12].map((offset) => saved.readUInt32LE(position + offset));
            expect(descriptor).to.eql([EXTSIG, header.crc, header.compressedSize, header.size]);
            expect(saved.readUInt32LE(position + 16), "central directory follows").to.equal(0x02014b50);
        });
    }

    it("the same instance can still read them after saving", () => {
        const zip = open();
        zip.toBuffer();
        expect(zip.getEntry("dummy.txt").getData("secret").toString()).to.equal(text);
    });

    it("entries that are not encrypted are saved without a descriptor", () => {
        const saved = new Zip(path.join(__dirname, "issue_555", "sample.docx")).toBuffer();
        const zip = new Zip(saved);
        expect(zip.getEntries().some((e) => e.header.flags_desc)).to.equal(false);
        expect(zip.test()).to.equal(true);
    });
});
