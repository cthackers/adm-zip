"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");
const ZipEntry = require("../zipEntry");
const Utils = require("../util");
const { DEFLATED, craftZip, collectCalls } = require("./helpers");

// The zip64 extra field only has the values that don't fit in the header, so where a
// value is depends on which other ones are there.

const { CENHDR, CENVER, CENSIZ, CENLEN, CENEXT, CENDSK, CENOFF, LOCHDR, LOCVER, LOCSIZ, LOCLEN, LOCEXT, ENDHDR, ENDSIZ } = Utils.Constants;
const MAX32 = 0xffffffff;
const CONTENT = "some content, some content, some content";
const positions = { size: CENLEN, compressedSize: CENSIZ, offset: CENOFF };

const extraField = (id, data) => {
    const header = Buffer.alloc(4);
    header.writeUInt16LE(id, 0);
    header.writeUInt16LE(data.length, 2);
    return Buffer.concat([header, data]);
};

const uint64 = (...values) => {
    const data = Buffer.alloc(values.length * 8);
    values.forEach((value, i) => Utils.writeBigUInt64LE(data, value, i * 8));
    return data;
};

// "first.txt" and "second.txt", the values of the second one are in the zip64 extra field
function createArchive(fields, { change = (data) => data, disk = false, values = {} } = {}) {
    const zip = craftZip(["first.txt", "second.txt"].map((name) => ({ name, content: CONTENT, method: DEFLATED })));
    const end = zip.length - ENDHDR;
    const central = end - CENHDR - "second.txt".length;
    const data = [];
    for (const field of Object.keys(positions)) {
        if (!fields.includes(field)) continue;
        data.push(uint64(field in values ? values[field] : zip.readUInt32LE(central + positions[field])));
        zip.writeUInt32LE(MAX32, central + positions[field]);
    }
    if (disk) {
        data.push(Buffer.alloc(4));
        zip.writeUInt16LE(0xffff, central + CENDSK);
    }
    const extra = Buffer.concat([extraField(0x9999, Buffer.from("other")), extraField(1, change(Buffer.concat(data)))]);
    zip.writeUInt16LE(extra.length, central + CENEXT);
    zip.writeUInt32LE(zip.readUInt32LE(end + ENDSIZ) + extra.length, end + ENDSIZ);
    return Buffer.concat([zip.slice(0, end), extra, zip.slice(end)]);
}

describe("zip64 extra field", () => {
    const combinations = [
        ["size"],
        ["compressedSize"],
        ["offset"],
        ["size", "compressedSize"],
        ["size", "offset"],
        ["compressedSize", "offset"],
        ["size", "compressedSize", "offset"]
    ];

    for (const fields of combinations) {
        for (const disk of [false, true]) {
            it(`with ${fields.join(", ")}${disk ? " and disk number" : ""}`, async () => {
                const archive = createArchive(fields, { disk });
                const zip = new Zip(archive);
                expect(zip.readAsText("second.txt")).to.equal(CONTENT);
                expect(zip.getEntry("second.txt").header.diskNumStart).to.equal(0);

                // after saving all values fit in the header again
                for (const saved of [new Zip(archive).toBuffer(), await new Zip(archive).toBufferPromise()]) {
                    const entry = new Zip(saved).getEntry("second.txt");
                    expect(entry.getData().toString()).to.equal(CONTENT);
                    expect(entry.extra).to.eql(extraField(0x9999, Buffer.from("other")));
                }
            });
        }
    }

    it("values that are not needed are ignored", () => {
        const archive = createArchive(["size", "compressedSize"], { change: (data) => Buffer.concat([data, uint64(12345)]) });
        expect(new Zip(archive).readAsText("second.txt")).to.equal(CONTENT);
    });

    it("missing values are an error", () => {
        const archive = createArchive(["size", "offset"], { change: (data) => data.slice(0, 8) });
        expect(() => new Zip(archive).getEntries()).to.throw(/Extra field parsing error/);
    });

    it("sizes are not cut to 32 bits", async () => {
        const size = 0x100000000 + CONTENT.length;
        const entry = new Zip(createArchive(["size"], { values: { size } })).getEntry("second.txt");
        expect(entry.header.size).to.equal(size);
        expect(entry.getData().toString()).to.equal(CONTENT);
        const [[data, err]] = await collectCalls((callback) => entry.getDataAsync(callback));
        expect(err).to.equal(undefined);
        expect(data.toString()).to.equal(CONTENT);

        const start = new Zip(createArchive(["offset"], { values: { offset: 0x100000000 } })).getEntry("second.txt");
        expect(() => start.getData()).to.throw(/Invalid LOC header/);
    });

    describe("large values are written to it", () => {
        const LARGE = 5000000000;

        const pack = (values, flags = 0) => {
            const entry = new ZipEntry({}, null);
            entry.entryName = "a.txt";
            entry.extra = Buffer.concat([extraField(1, uint64(1, 2, 3)), extraField(0x9999, Buffer.from("other"))]);
            Object.assign(entry.header, { size: 10, compressedSize: 20, offset: 30 }, values);
            entry.header.flags |= flags;
            return { local: entry.packLocalHeader(), central: entry.packCentralHeader(), descriptor: entry.header.dataDescriptorToBinary() };
        };

        for (const fields of combinations) {
            it(fields.join(", "), () => {
                const values = {};
                fields.forEach((field, i) => (values[field] = LARGE + i));
                const { local, central } = pack(values);

                const extra = central.slice(CENHDR + "a.txt".length);
                const expected = Object.keys(positions).filter((field) => fields.includes(field));
                expect(extra.slice(0, 4 + fields.length * 8)).to.eql(extraField(1, uint64(...expected.map((field) => values[field]))));
                expect(extra.slice(4 + fields.length * 8)).to.eql(extraField(0x9999, Buffer.from("other")));
                expect(central.readUInt16LE(CENVER)).to.equal(45);
                expect(local.readUInt16LE(LOCVER)).to.equal(45);

                const entry = new ZipEntry({}, null);
                entry.header = central.slice(0, CENHDR);
                entry.extra = extra;
                for (const [field, value] of Object.entries(Object.assign({ size: 10, compressedSize: 20, offset: 30 }, values))) {
                    expect(entry.header[field], field).to.equal(value);
                }

                // both sizes or none
                const hasSizes = fields.some((field) => field !== "offset");
                const localExtra = local.slice(LOCHDR + "a.txt".length);
                expect(local.readUInt16LE(LOCEXT)).to.equal(localExtra.length);
                expect(localExtra).to.eql(hasSizes ? extraField(1, uint64(values.size || 10, values.compressedSize || 20)) : Buffer.alloc(0));
                expect(local.readUInt32LE(LOCLEN)).to.equal(hasSizes ? MAX32 : 10);
                expect(local.readUInt32LE(LOCSIZ)).to.equal(hasSizes ? MAX32 : 20);
            });
        }

        it("0xFFFFFFFF is a large value, one less is not", () => {
            expect(pack({ size: MAX32 }).central.readUInt16LE(CENVER)).to.equal(45);
            const { central, local } = pack({ size: MAX32 - 1, compressedSize: MAX32 - 1, offset: MAX32 - 1 });
            expect(central.readUInt16LE(CENVER)).to.be.below(45);
            expect(central.readUInt32LE(CENLEN)).to.equal(MAX32 - 1);
            expect(local.readUInt16LE(LOCEXT)).to.equal(0);
        });

        it("data descriptors of encrypted entries", () => {
            const { descriptor } = pack({ size: LARGE, compressedSize: LARGE + 12 }, 0x9);
            expect(descriptor.slice(8)).to.eql(uint64(LARGE + 12, LARGE));
            expect(pack({}, 0x9).descriptor).to.have.length(16);
        });
    });
});
