"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");
const { STORED, DEFLATED, craftZip } = require("./helpers");

// With data in front of an archive, like a line break added by a server, all positions
// in it are too small. Other tools correct them, adm-zip refused the archive (issue #442)

const entries = [
    { name: "a.txt", content: "content a", method: STORED },
    { name: "folder/b.txt", content: "content b ".repeat(50), method: DEFLATED }
];
const archive = craftZip(entries);
const directory = archive.readUInt32LE(archive.length - 6);

const read = (zip) => zip.getEntries().map((entry) => [entry.entryName, zip.readAsText(entry)]);
const expected = entries.map(({ name, content }) => [name, content]);

// the same archive with zip64 values
function zip64() {
    const record = Buffer.alloc(56);
    record.writeUInt32LE(0x06064b50, 0);
    record.writeUInt32LE(44, 4);
    record.writeUInt32LE(2, 24);
    record.writeUInt32LE(2, 32);
    record.writeUInt32LE(archive.length - 22 - directory, 40);
    record.writeUInt32LE(directory, 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeUInt32LE(archive.length - 22, 8);
    locator.writeUInt32LE(1, 16);
    const end = Buffer.from(archive.slice(-22));
    end.fill(0xff, 8, 20);
    return Buffer.concat([archive.slice(0, -22), record, locator, end]);
}

describe("data in front of an archive", () => {
    const prefixes = {
        "a line break": Buffer.from("\r\n"),
        "one byte": Buffer.from("x"),
        "a program": Buffer.alloc(100000, "#!/bin/sh\n")
    };

    for (const [title, prefix] of Object.entries(prefixes)) {
        it(`reads and saves an archive behind ${title}`, async () => {
            const data = Buffer.concat([prefix, archive]);
            expect(read(new Zip(data))).to.eql(expected);
            expect(new Zip(data).test()).to.equal(true);

            const zip = new Zip(data, { readEntries: true });
            zip.addFile("new.txt", Buffer.from("new"));
            for (const saved of [zip.toBuffer(), await zip.toBufferPromise()]) {
                expect(read(new Zip(saved))).to.have.deep.members([...expected, ["new.txt", "new"]]);
            }
            expect(read(zip)).to.have.deep.members([...expected, ["new.txt", "new"]]);
        });
    }

    it("reads a zip64 archive", () => {
        expect(read(new Zip(Buffer.concat([Buffer.from("\r\n"), zip64()])))).to.eql(expected);
    });

    describe("is refused", () => {
        // changes the archive before the data is added
        const changed = (change) => {
            const data = Buffer.from(archive);
            change(data);
            return data;
        };
        const prefix = Buffer.from("\r\n");
        const second = archive.indexOf("PK\x01\x02", directory + 1, "latin1");

        const cases = {
            "when one file is not where it should be": Buffer.concat([prefix, changed((data) => data.writeUInt32LE(3, second + 42))]),
            "when the position of a file fits without the correction": Buffer.concat([
                archive.slice(0, 44), // the first file, once more
                changed((data) => data.writeUInt32LE(44, directory + 42))
            ]),
            "when the size of the directory is wrong": Buffer.concat([prefix, changed((data) => data.writeUInt32LE(archive.length - 22 - directory - 1, data.length - 10))]),
            "when the size covers only the last file": Buffer.concat([prefix, changed((data) => data.writeUInt32LE(archive.length - 22 - second, data.length - 10))]),
            "when there are bytes behind the directory": Buffer.concat([prefix, archive.slice(0, -22), Buffer.from("xx"), archive.slice(-22)]),
            "when data is missing at the start": archive.slice(2)
        };
        for (const [title, data] of Object.entries(cases)) {
            it(title, () => {
                const zip = new Zip(data);
                // also when it is tried again
                for (let i = 0; i < 2; i++) expect(() => zip.getEntries()).to.throw(/Invalid CEN header|Ambiguous archive|Number of disk entries/);
            });
        }

        it("when files overlap", () => {
            const data = craftZip([entries[0], { ...entries[1], offset: 0 }]);
            expect(() => new Zip(Buffer.concat([prefix, data])).getEntries()).to.throw(/overlaps other data/);
        });

        it("when it is larger than maxSize", () => {
            expect(() => new Zip(Buffer.concat([prefix, archive]), { maxSize: 100 }).getEntries()).to.throw(/larger than the allowed 100 bytes/);
        });
    });
});
