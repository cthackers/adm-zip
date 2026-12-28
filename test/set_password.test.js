"use strict";

const { expect } = require("chai");
const { createHash } = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const { STORED, collectCalls } = require("./helpers");

// Creating archives with a password (issue #398)

const long = "How much wood could a woodchuck chuck. ".repeat(60);
const contents = { "a.txt": "short", "empty.txt": "", "folder/long.txt": long, "stored.txt": long };
const AES_FIELD = Buffer.from([0x01, 0x99, 7, 0]);

function create() {
    const zip = new Zip();
    for (const [name, content] of Object.entries(contents)) zip.addFile(name, Buffer.from(content));
    zip.addFile("dir/", Buffer.alloc(0));
    zip.getEntry("stored.txt").header.method = STORED;
    return zip;
}
const files = (zip) => zip.getEntries().filter((entry) => !entry.isDirectory);
const read = (zip, pass) => files(zip).reduce((all, entry) => Object.assign(all, { [entry.entryName]: entry.getData(pass).toString() }), {});
const asset = (name) => path.join(__dirname, "assets", name);

const saves = { toBuffer: async (zip) => zip.toBuffer(), toBufferPromise: (zip) => zip.toBufferPromise() };
const methods = { "the default": [undefined, 3], aes256: ["aes256", 3], aes192: ["aes192", 2], aes128: ["aes128", 1], zipcrypto: ["zipcrypto", 0] };

describe("setPassword", () => {
    for (const [saveName, save] of Object.entries(saves)) {
        for (const [title, [method, strength]] of Object.entries(methods)) {
            const setPassword = (zip, pass) => (method ? zip.setPassword(pass, { method }) : zip.setPassword(pass));

            it(`${saveName} encrypts all files with ${title}`, async () => {
                for (const pass of ["secret", Buffer.from("secret"), "pässwörd"]) {
                    const zip = create();
                    setPassword(zip, pass);
                    const saved = await save(zip);
                    expect(saved.includes("woodchuck")).to.equal(false);

                    const reopened = new Zip(saved);
                    expect(read(reopened, pass)).to.eql(contents);
                    expect(reopened.getEntry("dir/").header.encrypted).to.equal(false);
                    for (const entry of files(reopened)) {
                        expect(entry.header.encrypted).to.equal(true);
                        expect(entry.header.flags_desc).to.equal(false);
                        // zipcrypto accepts one of 256 wrong passwords, which leads to other errors
                        if (strength) expect(() => entry.getData("wrong")).to.throw(/password/i);
                        else if (entry.header.size) expect(() => entry.getData("wrong")).to.throw();
                        expect(() => entry.getData()).to.throw(/Incompatible password parameter/);
                        const field = entry.extra.indexOf(AES_FIELD);
                        if (strength) {
                            expect(entry.extra[field + 8]).to.equal(strength);
                            expect(entry.header.method).to.equal(99);
                            // would allow to guess the content of short files
                            expect(entry.header.crc).to.equal(0);
                        } else {
                            expect(field).to.equal(-1);
                        }
                    }
                }
            });

            it(`${saveName} encrypts the files of an existing archive with ${title}`, async () => {
                const originals = [asset("normal.zip"), asset("store.zip"), asset("stream-nozip64.zip"), path.join(__dirname, "issue_555", "sample.docx")];
                for (const original of originals) {
                    const hashes = (zip, pass) => files(zip).map((entry) => entry.entryName + createHash("md5").update(entry.getData(pass)).digest("hex"));
                    const zip = new Zip(original);
                    const expected = hashes(zip);
                    setPassword(zip, "secret");
                    const reopened = new Zip(await save(zip));
                    expect(files(reopened).every((entry) => entry.header.encrypted)).to.equal(true);
                    expect(hashes(reopened, "secret")).to.have.members(expected);
                }
            });

            it(`${saveName} can be repeated with ${title}`, async () => {
                const zip = create();
                setPassword(zip, "secret");
                const expected = Object.assign({}, contents);
                for (let i = 0; i < 3; i++) {
                    zip.addFile(`new${i}.txt`, Buffer.from(`new ${i}`));
                    zip.updateFile("a.txt", Buffer.from(`changed ${i}`));
                    Object.assign(expected, { [`new${i}.txt`]: `new ${i}`, "a.txt": `changed ${i}` });
                    const saved = await save(zip);
                    expect(read(new Zip(saved), "secret")).to.eql(expected);
                    // the same object knows the password
                    expect(read(zip)).to.eql(expected);
                }
            });
        }

        it(`${saveName} keeps files that have another password`, async () => {
            const zip = new Zip(asset("aes-7zip.zip"));
            zip.addFile("new.txt", Buffer.from("new"));
            zip.updateFile("stored128.txt", Buffer.from("changed"));
            zip.setPassword("other");
            const reopened = new Zip(await save(zip));
            expect(reopened.readFile("new.txt", "other").toString()).to.equal("new");
            expect(reopened.readFile("stored128.txt", "other").toString()).to.equal("changed");
            expect(reopened.readFile("folder/long.txt", "secret").toString()).to.equal(long);
            expect(() => reopened.readFile("folder/long.txt", "other")).to.throw(/Wrong Password/);
        });

        it(`${saveName} saves new files without encryption after setPassword(null)`, async () => {
            const zip = create();
            zip.setPassword("secret");
            await save(zip);
            zip.setPassword(null);
            zip.addFile("new.txt", Buffer.from("new"));
            const reopened = new Zip(await save(zip));
            expect(reopened.readAsText("new.txt")).to.equal("new");
            expect(reopened.getEntry("a.txt").header.encrypted).to.equal(true);
        });

        it(`${saveName} never uses the same salt twice`, async () => {
            const salts = new Set();
            for (let i = 0; i < 2; i++) {
                const zip = create();
                zip.setPassword("secret");
                const saved = await save(zip);
                for (const { header } of files(new Zip(saved))) {
                    const start = header.offset + 30 + saved.readUInt16LE(header.offset + 26) + saved.readUInt16LE(header.offset + 28);
                    salts.add(saved.toString("hex", start, start + 16));
                }
            }
            expect(salts.size).to.equal(2 * Object.keys(contents).length);
        });

        it(`${saveName} does not change entries that were read before`, async () => {
            const zip = new Zip(asset("store.zip"));
            const [entry] = files(zip);
            const before = entry.getData().toString("hex");
            zip.setPassword("secret");
            await save(zip);
            expect(entry.getData().toString("hex")).to.equal(before);
        });
    }

    it("refuses passwords and methods that are not valid", () => {
        const zip = create();
        for (const pass of [undefined, "", Buffer.alloc(0), 1234, true, {}, []]) {
            expect(() => zip.setPassword(pass), String(pass)).to.throw(/Incompatible password parameter/);
        }
        expect(() => zip.setPassword()).to.throw(/Incompatible password parameter/);
        for (const method of ["aes", "AES256", "constructor", "", null, 3]) {
            expect(() => zip.setPassword("secret", { method }), String(method)).to.throw(/unsupported encryption/);
        }
    });

    it("keeps its own copy of the password", () => {
        const zip = create();
        const pass = Buffer.from("secret");
        zip.setPassword(pass);
        pass.fill(0);
        expect(read(new Zip(zip.toBuffer()), "secret")).to.eql(contents);
    });

    it("is not needed to get the compressed data of an entry", () => {
        const zip = create();
        const before = zip.getEntry("folder/long.txt").getCompressedData();
        zip.setPassword("secret");
        expect(zip.getEntry("folder/long.txt").getCompressedData().equals(before)).to.equal(true);
        expect(read(new Zip(zip.toBuffer()), "secret")).to.eql(contents);
    });

    it("is used for reading and extracting when no other password is given", async () => {
        const target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-set-password-"));
        try {
            const zip = new Zip(asset("aes-7zip.zip"));
            zip.setPassword("secret");
            expect(zip.test()).to.equal(true);
            expect(zip.test("wrong")).to.equal(false);
            expect(zip.readAsText("folder/long.txt")).to.equal(long);
            const file = path.join(target, "folder", "long.txt");
            for (const run of [() => zip.extractAllTo(target), () => zip.extractAllToAsync(target), () => zip.extractEntryTo("folder/", target)]) {
                await run();
                expect(fs.readFileSync(file, "utf8")).to.equal(long);
                fs.rmSync(target, { recursive: true });
                fs.mkdirSync(target);
            }
            zip.setPassword("wrong");
            expect(() => zip.readAsText("folder/long.txt")).to.throw(/Wrong Password/);
            expect(zip.readAsText("folder/long.txt", "utf8", "secret")).to.equal(long);
        } finally {
            fs.rmSync(target, { recursive: true, force: true });
        }
    });

    it("writeZip and writeZipPromise save encrypted files", async () => {
        const target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-set-password-"));
        try {
            const file = path.join(target, "protected.zip");
            for (const method of ["writeZip", "writeZipPromise"]) {
                const zip = create();
                zip.setPassword("secret");
                await zip[method](file);
                expect(read(new Zip(file), "secret")).to.eql(contents);
                fs.unlinkSync(file);
            }
        } finally {
            fs.rmSync(target, { recursive: true, force: true });
        }
    });
});

describe("reading with a password", () => {
    const name = "folder/long.txt";
    const open = () => new Zip(asset("aes-7zip.zip"));

    for (const pass of ["secret", Buffer.from("secret")]) {
        it(`works with all functions, password as ${typeof pass}`, async () => {
            expect(open().readAsText(name, "utf8", pass)).to.equal(long);
            expect(open().readAsText(name, undefined, pass)).to.equal(long);
            expect((await collectCalls((cb) => open().readFileAsync(name, cb, pass)))[0][0].toString()).to.equal(long);
            expect(await collectCalls((cb) => open().readAsTextAsync(name, cb, "utf8", pass))).to.eql([[long]]);
        });
    }

    it("reports a wrong password", async () => {
        expect(() => open().readAsText(name, "utf8", "wrong")).to.throw(/Wrong Password/);
        for (const start of [(cb) => open().readFileAsync(name, cb, "wrong"), (cb) => open().readAsTextAsync(name, cb, "utf8", "wrong")]) {
            const calls = await collectCalls(start);
            expect(calls).to.have.lengthOf(1);
            expect(calls[0][1])
                .to.be.an("error")
                .with.property("message")
                .that.matches(/Wrong Password/);
        }
    });
});
