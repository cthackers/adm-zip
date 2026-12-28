"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");

// Content given as an ArrayBuffer, for example from fetch, was saved as an empty file

describe("content of a file", () => {
    const text = "content ä";
    const bytes = new Uint8Array(Buffer.from(text));

    const contents = {
        string: text,
        Buffer: Buffer.from(text),
        Uint8Array: bytes,
        ArrayBuffer: bytes.buffer
    };
    const changes = {
        addFile: (zip, content) => zip.addFile("new.txt", content),
        "addFile, existing file": (zip, content) => zip.addFile("a.txt", content),
        updateFile: (zip, content) => zip.updateFile("a.txt", content),
        setData: (zip, content) => zip.getEntry("a.txt").setData(content)
    };

    for (const [type, content] of Object.entries(contents)) {
        for (const [change, run] of Object.entries(changes)) {
            it(`${change} with ${type}`, async () => {
                const source = new Zip();
                source.addFile("a.txt", Buffer.from("old"));
                const zip = new Zip(source.toBuffer());
                run(zip, content);

                const name = change === "addFile" ? "new.txt" : "a.txt";
                for (const saved of [zip.toBuffer(), await zip.toBufferPromise()]) {
                    // reading also verifies the checksum
                    expect(new Zip(saved).readAsText(name)).to.equal(text);
                }
            });
        }
    }

    it("an empty ArrayBuffer is an empty file", () => {
        const zip = new Zip();
        zip.addFile("a.txt", new ArrayBuffer(0));
        expect(new Zip(zip.toBuffer()).getEntry("a.txt").getData()).to.have.lengthOf(0);
    });
});
