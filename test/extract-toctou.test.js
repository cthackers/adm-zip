const fs = require("fs");
const os = require("os");
const path = require("path");
const { expect } = require("chai");
const AdmZip = require("../adm-zip");

// Regression tests for the extraction TOCTOU: assertPathSafe() used to
// run before an entry was decompressed, so a directory inside the
// destination could be swapped for a symbolic link while decompression
// was in progress and the entry would then be written outside the
// destination. The stubs below perform that swap deterministically,
// at exactly the point an attacker racing the extraction would.
describe("extract TOCTOU (symbolic link swap after validation)", function () {
    let root;
    let dest;
    let outside;

    beforeEach(function () {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-toctou-"));
        dest = path.join(root, "dest");
        outside = path.join(root, "outside");
        fs.mkdirSync(path.join(dest, "sub"), { recursive: true });
        fs.mkdirSync(outside, { recursive: true });
        fs.writeFileSync(path.join(outside, "file.txt"), "original");
    });

    afterEach(function () {
        fs.rmSync(root, { recursive: true, force: true });
    });

    function swapSubDirForSymlink() {
        fs.rmSync(path.join(dest, "sub"), { recursive: true, force: true });
        fs.symlinkSync(outside, path.join(dest, "sub"), "junction");
    }

    function makeZip() {
        const zip = new AdmZip();
        zip.addFile("sub/file.txt", Buffer.from("pwned"));
        return zip;
    }

    function outsideContent() {
        return fs.readFileSync(path.join(outside, "file.txt"), "utf8");
    }

    it("extractAllTo re-validates after decompressing an entry", function () {
        if (process.platform === "win32") this.skip();
        const zip = makeZip();
        const entry = zip.getEntry("sub/file.txt");
        const getData = entry.getData.bind(entry);
        entry.getData = function () {
            swapSubDirForSymlink();
            return getData();
        };
        expect(function () {
            zip.extractAllTo(dest, true);
        }).to.throw(/file in the way/);;
        expect(outsideContent()).to.equal("original");
    });

    it("extractAllToAsync re-validates after decompressing an entry", function (done) {
        if (process.platform === "win32") return this.skip();
        const zip = makeZip();
        const entry = zip.getEntry("sub/file.txt");
        const getDataAsync = entry.getDataAsync.bind(entry);
        entry.getDataAsync = function (callback) {
            getDataAsync(function (data, err) {
                swapSubDirForSymlink();
                callback(data, err);
            });
        };
        zip.extractAllToAsync(dest, true, false, function (err) {
            try {
                expect(err).to.be.an("error");
                expect(outsideContent()).to.equal("original");
                done();
            } catch (e) {
                done(e);
            }
        });
    });

    it("extractEntryTo does not follow a final-component symlink swapped in during decompression", function () {
        if (process.platform === "win32") this.skip();
        const zip = makeZip();
        const entry = zip.getEntry("sub/file.txt");
        const getData = entry.getData.bind(entry);
        entry.getData = function () {
            fs.symlinkSync(path.join(outside, "file.txt"), path.join(dest, "sub", "file.txt"));
            return getData();
        };
        expect(function () {
            zip.extractEntryTo(entry, dest, true, true);
        }).to.throw(/file in the way/);;
        expect(outsideContent()).to.equal("original");
    });

    it("extractAllTo with overwrite=false keeps a file created after validation", function () {
        const zip = makeZip();
        const entry = zip.getEntry("sub/file.txt");
        const getData = entry.getData.bind(entry);
        entry.getData = function () {
            fs.writeFileSync(path.join(dest, "sub", "file.txt"), "keep me");
            return getData();
        };
        zip.extractAllTo(dest, false);
        expect(fs.readFileSync(path.join(dest, "sub", "file.txt"), "utf8")).to.equal("keep me");
    });

    it("still extracts normally when nothing is swapped", function () {
        const zip = makeZip();
        zip.extractAllTo(dest, true);
        expect(fs.readFileSync(path.join(dest, "sub", "file.txt"), "utf8")).to.equal("pwned");
    });

        function stubEntryGetData(entry, during) {
            const getData = entry.getData.bind(entry);
            entry.getData = function () {
                during();
                return getData();
            };
        }
    
        function stubEntryGetDataAsync(entry, during) {
            const getDataAsync = entry.getDataAsync.bind(entry);
            entry.getDataAsync = function (callback) {
                getDataAsync(function (data, err) {
                    during();
                    callback(data, err);
                });
            };
        }
    
        function linkFinalComponent() {
            fs.symlinkSync(path.join(outside, "file.txt"), path.join(dest, "sub", "file.txt"));
        }
    
        it("extractEntryTo re-validates a parent directory swapped during decompression", function () {
            if (process.platform === "win32") this.skip();
            const zip = makeZip();
            stubEntryGetData(zip.getEntry("sub/file.txt"), swapSubDirForSymlink);
            expect(function () {
                zip.extractEntryTo("sub/file.txt", dest, true, true);
            }).to.throw(/file in the way/);
            expect(outsideContent()).to.equal("original");
        });
    
        it("extractAllTo does not follow a final-component symlink swapped in during decompression", function () {
            if (process.platform === "win32") this.skip();
            const zip = makeZip();
            stubEntryGetData(zip.getEntry("sub/file.txt"), linkFinalComponent);
            expect(function () {
                zip.extractAllTo(dest, true);
            }).to.throw(/file in the way|symbolic link/);
            expect(outsideContent()).to.equal("original");
        });
    
    
    
        it("extractAllToAsync does not follow a final-component symlink swapped in during decompression", function (done) {
            if (process.platform === "win32") return this.skip();
            const zip = makeZip();
            stubEntryGetDataAsync(zip.getEntry("sub/file.txt"), linkFinalComponent);
            zip.extractAllToAsync(dest, true, false, function (err) {
                try {
                    expect(err).to.be.an("error");
                    expect(outsideContent()).to.equal("original");
                    done();
                } catch (e) {
                    done(e);
                }
            });
            });
    
        it("extractEntryTo with overwrite=false keeps a file created after validation", function () {
            const zip = makeZip();
            stubEntryGetData(zip.getEntry("sub/file.txt"), function () {
                fs.writeFileSync(path.join(dest, "sub", "file.txt"), "keep me");
            });
            expect(function () { zip.extractEntryTo("sub/file.txt", dest, true, false); }).to.throw(/already exists/);
            expect(fs.readFileSync(path.join(dest, "sub", "file.txt"), "utf8")).to.equal("keep me");
        });
    
        it("extractAllToAsync still extracts normally when nothing is swapped", function (done) {
            const zip = makeZip();
            zip.extractAllToAsync(dest, true, false, function (err) {
                try {
                    expect(err).to.not.exist;
                    expect(fs.readFileSync(path.join(dest, "sub", "file.txt"), "utf8")).to.equal("pwned");
                    done();
                } catch (e) {
                    done(e);
                }
            });
        });
    
        it("extractAllTo with overwrite=true truncates a longer file created after validation", function () {
            const zip = makeZip();
            stubEntryGetData(zip.getEntry("sub/file.txt"), function () {
                fs.writeFileSync(path.join(dest, "sub", "file.txt"), "a much longer previous content");
            });
            zip.extractAllTo(dest, true);
            expect(fs.readFileSync(path.join(dest, "sub", "file.txt"), "utf8")).to.equal("pwned");
        });
    
        it("extractAllTo with overwrite=true replaces an existing read-only file", function () {
            if (process.platform === "win32") this.skip();
            const target = path.join(dest, "sub", "file.txt");
            fs.writeFileSync(target, "read-only original");
            fs.chmodSync(target, 0o444);
            const zip = makeZip();
            zip.extractAllTo(dest, true);
            expect(fs.readFileSync(target, "utf8")).to.equal("pwned");
        });
    
});
