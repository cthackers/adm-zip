"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");

// Data behind an archive was taken as part of its comment, but the length of the comment
// was not updated. Saving such an archive wrote one that could not be opened.

function create(comment) {
    const zip = new Zip();
    zip.addFile("a.txt", Buffer.from("content"));
    if (comment) zip.addZipComment(comment);
    return zip.toBuffer();
}

const saves = { toBuffer: async (zip) => zip.toBuffer(), toBufferPromise: (zip) => zip.toBufferPromise() };
const cases = {
    "a few bytes": [Buffer.concat([create("my comment"), Buffer.from("xyz")]), "my comment"],
    "more bytes than the header has": [Buffer.concat([create("my comment"), Buffer.alloc(1000, "x")]), "my comment"],
    "bytes without a comment": [Buffer.concat([create(), Buffer.from("xyz")]), ""],
    "no bytes": [create("my comment"), "my comment"],
    "a comment that was cut off": [create("my comment").slice(0, -4), "my com"]
};

describe("archives with data behind the comment", () => {
    for (const [title, [data, comment]] of Object.entries(cases)) {
        for (const [name, save] of Object.entries(saves)) {
            it(`${name} saves a readable archive with ${title}`, async () => {
                let zip = new Zip(data);
                for (let i = 0; i < 3; i++) {
                    expect(zip.getZipComment()).to.equal(comment);
                    expect(zip.readAsText("a.txt")).to.equal("content");
                    const saved = await save(zip);
                    expect(saved.readUInt16LE(saved.length - comment.length - 2)).to.equal(comment.length);
                    zip = new Zip(saved);
                }
            });
        }
    }
});
