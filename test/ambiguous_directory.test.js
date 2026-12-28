"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");
const { STORED, craftZip } = require("./helpers");

// An archive could show other entries to adm-zip than to other tools, so that a virus
// scanner approves files that are not the ones being extracted.

const ENDSIG = 0x06054b50;
const MAX16 = 0xffff;
const MAX32 = 0xffffffff;

function end({ count, total = count, size, offset, comment = 0 }) {
    const data = Buffer.alloc(22);
    data.writeUInt32LE(ENDSIG, 0);
    data.writeUInt16LE(count, 8);
    data.writeUInt16LE(total, 10);
    data.writeUInt32LE(size, 12);
    data.writeUInt32LE(offset, 16);
    data.writeUInt16LE(comment, 20);
    return data;
}

function zip64Record({ count, size, offset }) {
    const data = Buffer.alloc(56);
    data.writeUInt32LE(0x06064b50, 0);
    data.writeUInt32LE(44, 4);
    data.writeUInt32LE(count, 24);
    data.writeUInt32LE(count, 32);
    data.writeUInt32LE(size, 40);
    data.writeUInt32LE(offset, 48);
    return data;
}

function zip64Locator(position) {
    const data = Buffer.alloc(20);
    data.writeUInt32LE(0x07064b50, 0);
    data.writeUInt32LE(position, 8);
    data.writeUInt32LE(1, 16);
    return data;
}

// good.txt and evil.txt, and a central directory that lists them in this order
const archive = craftZip(["good.txt", "evil.txt"].map((name) => ({ name, content: name, method: STORED })));
const offset = archive.readUInt32LE(archive.length - 6);
const files = archive.slice(0, offset);
const directory = archive.slice(offset, -22);
const size = directory.length;
const record = size / 2;
const [good, evil] = [directory.slice(0, record), directory.slice(record)];

// a directory with evil.txt followed by one with good.txt
const twoDirectories = Buffer.concat([files, evil, good]);
const evilEnd = { count: 1, size: record, offset };
const goodEnd = { count: 1, size: record, offset: offset + record };

const names = (data, options) => new Zip(data, options).getEntries().map((entry) => entry.entryName);
const both = ["good.txt", "evil.txt"];

describe("archives that can be read in different ways", () => {
    const complete = { count: 2, size, offset };
    const zip64End = end({ count: MAX16, size: MAX32, offset: MAX32 });
    const inComment = end(goodEnd);
    const goodWithLongComment = Buffer.from(good);
    goodWithLongComment.writeUInt16LE(22, 32); // skips the END header

    const ambiguous = {
        "the offset and the size lead to different directories": [twoDirectories, end({ ...goodEnd, offset })],
        "an END header in the comment of another one": [twoDirectories, end({ ...evilEnd, comment: inComment.length + 3 }), inComment, Buffer.from("xyz")],
        "fewer entries announced than present": [files, directory, end({ ...complete, count: 1 })],
        "no entries announced": [files, directory, end({ ...complete, count: 0 })],
        "no entries and no size announced": [files, directory, end({ count: 0, size: 0, offset })],
        "a directory without a size": [files, directory, end({ ...complete, size: 0 })],
        "a size that covers the last entry only": [files, directory, end({ ...complete, size: record })],
        "different numbers of entries": [files, directory, end({ ...complete, total: 1 })],
        "entries behind the END header": [files, goodWithLongComment, end({ count: 2, size: record, offset, comment: record }), evil],
        "zip64 values that contradict the END header": [twoDirectories, zip64Record(evilEnd), zip64Locator(twoDirectories.length), end(goodEnd)],
        "two zip64 records": [twoDirectories, zip64Record(evilEnd), zip64Record(goodEnd), zip64Locator(twoDirectories.length), zip64End]
    };
    for (const [title, parts] of Object.entries(ambiguous)) {
        it(`rejects ${title}`, () => {
            const zip = new Zip(Buffer.concat(parts));
            for (let i = 0; i < 2; i++) expect(() => zip.getEntries()).to.throw(/Ambiguous archive/);
            expect(() => new Zip(Buffer.concat(parts), { readEntries: true })).to.throw(/Ambiguous archive/);
        });
    }

    it("uses the last END header when an earlier one overlaps it", () => {
        const overlapping = end(evilEnd).slice(0, 20);
        expect(names(Buffer.concat([twoDirectories, overlapping, end(goodEnd)]))).to.eql(["good.txt"]);
    });

    const accepted = {
        "a regular archive": [files, directory, end(complete)],
        "an empty archive": [end({ count: 0, size: 0, offset: 0 })],
        "a comment": [files, directory, end({ ...complete, comment: 5 }), Buffer.from("hello")],
        "bytes behind the archive": [files, directory, end(complete), Buffer.alloc(100)],
        "a comment that was cut off": [files, directory, end({ ...complete, comment: 50 }), Buffer.from("hello")],
        "a wrong size that leads nowhere": [files, directory, end({ ...complete, size: size + 7 })],
        "bytes between the directory and the END header": [files, directory, Buffer.alloc(9), end(complete)],
        "a zip64 archive": [files, directory, zip64Record(complete), zip64Locator(offset + size), zip64End],
        "a zip64 archive with the values in both headers": [files, directory, zip64Record(complete), zip64Locator(offset + size), end(complete)],
        "a zip64 record that is not where the locator says": [files, directory, zip64Record(complete), zip64Locator(3), zip64End]
    };
    for (const [title, parts] of Object.entries(accepted)) {
        it(`still reads ${title}`, () => {
            expect(names(Buffer.concat(parts))).to.eql(title === "an empty archive" ? [] : both);
        });
    }

    for (const [name, save] of Object.entries({ toBuffer: async (zip) => zip.toBuffer(), toBufferPromise: (zip) => zip.toBufferPromise() })) {
        it(`${name} keeps the archive readable, also when saved repeatedly`, async () => {
            for (const zip of [new Zip(), new Zip(archive)]) {
                const expected = zip.getEntries().map((entry) => entry.entryName);
                for (let i = 0; i < 3; i++) {
                    zip.addFile(`file${i}.txt`, Buffer.from("content"));
                    zip.addZipComment("comment ".repeat(i));
                    expected.push(`file${i}.txt`);
                    const saved = await save(zip);
                    expect(zip.getEntries().map((entry) => entry.entryName)).to.have.members(expected);
                    expect(names(saved)).to.have.members(expected);
                }
            }
        });
    }

    it("still reads an archive inside of an archive", () => {
        const outer = new Zip();
        outer.addFile("inner.zip", archive);
        outer.getEntry("inner.zip").header.method = STORED;
        const saved = outer.toBuffer();
        expect(names(saved)).to.eql(["inner.zip"]);
        expect(names(new Zip(saved).readFile("inner.zip"))).to.eql(both);
    });

    it("option trailingSpace finds an archive with a lot of data behind it", () => {
        const data = Buffer.concat([archive, Buffer.alloc(100000)]);
        expect(() => new Zip(data)).to.throw(/No END header found/);
        expect(names(data, { trailingSpace: true })).to.eql(both);
    });
});
