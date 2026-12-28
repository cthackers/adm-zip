"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");

// Zip dates go from 1980 to 2107. Dates from 2044 on were saved as 1980.

describe("entry dates", () => {
    const save = (date) => {
        const zip = new Zip();
        zip.addFile("a.txt", Buffer.from("content"));
        zip.getEntry("a.txt").header.time = date;
        return zip.toBuffer();
    };

    for (const date of [
        new Date(1980, 0, 1, 0, 0, 0),
        new Date(2026, 5, 15, 12, 30, 20),
        new Date(2043, 11, 31, 23, 59, 58),
        new Date(2044, 0, 1, 0, 0, 0),
        new Date(2107, 11, 31, 23, 59, 58)
    ]) {
        it(`${date.getFullYear()} is kept`, () => {
            const saved = save(date);
            const { header } = new Zip(saved).getEntry("a.txt");
            expect(header.time).to.eql(date);
            // the date is stored twice, before the file and in the central directory
            expect(saved.readUInt32LE(10)).to.equal(header.timeval);
        });
    }

    it("dates before 1980 are saved as 1980", () => {
        expect(new Zip(save(new Date(1970, 5, 5))).getEntry("a.txt").header.time).to.eql(new Date(1980, 0, 1));
    });
});
