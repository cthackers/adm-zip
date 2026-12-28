"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");

// Zip data given as a Uint8Array or ArrayBuffer was ignored and an empty archive was
// opened instead (issue #337)

describe("zip data as a Uint8Array or ArrayBuffer", () => {
    const source = new Zip();
    source.addFile("folder/a.txt", Buffer.from("content"));
    source.addZipComment("comment");
    const data = new Uint8Array(source.toBuffer());

    const padded = new Uint8Array(data.length + 20).fill(0xff);
    padded.set(data, 7);

    const inputs = {
        "first argument": () => new Zip(data),
        "input option": () => new Zip({ input: data }),
        "part of a larger array": () => new Zip(padded.subarray(7, 7 + data.length)),
        ArrayBuffer: () => new Zip(data.buffer),
        "ArrayBuffer as input option": () => new Zip({ input: data.buffer })
    };

    for (const [name, open] of Object.entries(inputs)) {
        it(name, async () => {
            const zip = open();
            expect(zip.getEntries().map((entry) => entry.entryName)).to.eql(["folder/a.txt"]);
            expect(zip.readAsText("folder/a.txt")).to.equal("content");
            expect(zip.getZipComment()).to.equal("comment");

            zip.addFile("b.txt", Buffer.from("new"));
            for (const saved of [zip.toBuffer(), await zip.toBufferPromise()]) {
                const reopened = new Zip(saved);
                expect(reopened.readAsText("folder/a.txt")).to.equal("content");
                expect(reopened.readAsText("b.txt")).to.equal("new");
            }
        });
    }

    it("options are still used", () => {
        for (const input of [data, data.buffer]) {
            expect(() => new Zip(input, { maxSize: 3 }).getEntries()).to.throw("ADM-ZIP: Unpacked files are larger than the allowed 3 bytes");
        }
    });

    it("data that is not a zip is refused", () => {
        for (const input of [new Uint8Array(50), new Uint8Array(0), new ArrayBuffer(50), new ArrayBuffer(0)]) {
            expect(() => new Zip(input).getEntries()).to.throw("No END header found");
        }
    });
});
