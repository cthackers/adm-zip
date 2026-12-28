const nodeFs = require("fs");
const pth = require("path");
const Errors = require("./errors");

const isWin = process.platform === "win32";
const isLinux = process.platform === "linux" || process.platform === "android";

const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL } = nodeFs.constants;
// not available on Windows
const O_DIRECTORY = nodeFs.constants.O_DIRECTORY || 0;
const O_NOFOLLOW = nodeFs.constants.O_NOFOLLOW || 0;
const O_NONBLOCK = nodeFs.constants.O_NONBLOCK || 0;
// Linux only and not exposed by Node: refer to a file without needing read permission
const O_PATH = 0o10000000;

/**
 * Writes extracted files and folders without leaving the target folder, also when another
 * user of the machine can change its content at the same time.
 *
 * Checking a path and using it afterwards is not enough: a folder can be replaced by a
 * symlink in between. On Linux every folder below the target is therefore opened, starting
 * at the target and never following a symlink, and used through /proc/self/fd, which keeps
 * referring to the opened folder whatever happens to its name.
 *
 * Node has no equivalent for other systems, and custom fs modules may not have one either.
 * There the path is checked again directly before and after opening a file. That leaves a
 * very short gap, so the target should not be writable by untrusted users.
 */
module.exports = function (/*Utils*/ filetools) {
    const fs = filetools.fs;
    let canPin; // are folders usable through /proc/self/fd, unknown until the first use

    const inTheWay = (path) => Errors.FILE_IN_THE_WAY(`"${path}"`);
    const fdPath = (fd) => "/proc/self/fd/" + fd;

    // errors should show the real path and not the one in /proc
    function withRealPath(err, used, real) {
        if (used !== real && typeof err.path === "string" && err.path.startsWith(used)) {
            err.message = err.message.replace(err.path, () => real + err.path.slice(used.length));
            err.path = real + err.path.slice(used.length);
        }
        return err;
    }

    function checkPinning(folder) {
        if (!isLinux) return false;
        let fd;
        try {
            fd = fs.openSync(folder, O_PATH | O_DIRECTORY);
            const opened = fs.fstatSync(fd);
            const pinned = fs.statSync(fdPath(fd) + "/.");
            return opened.ino === pinned.ino && opened.dev === pinned.dev;
        } catch (err) {
            // running out of descriptors says nothing about the support
            if (err.code === "EMFILE" || err.code === "ENFILE") throw err;
            return false;
        } finally {
            if (fd !== undefined) fs.closeSync(fd);
        }
    }

    // Opens a folder at or below root, the caller has to close it
    function openFolder(root, folder, create) {
        root = pth.resolve(root);
        folder = pth.resolve(folder);
        filetools.assertPathSafe(root, folder);

        const relative = pth.relative(root, folder);
        const parts = relative ? relative.split(pth.sep) : [];
        if (parts[0] === ".." || pth.isAbsolute(relative)) throw Errors.INVALID_FILENAME();

        // the target folder itself is chosen by the caller and may be a symlink
        if (create && !fs.existsSync(root)) filetools.makeDir(root);
        // A custom fs may know nothing but the target. Otherwise use a folder nobody can
        // replace, as the result is kept.
        if (canPin === undefined) canPin = checkPinning(fs === nodeFs ? "/" : root);

        if (!canPin) {
            if (create) {
                filetools.makeDir(folder);
                filetools.assertPathSafe(root, folder);
            }
            return { path: folder, real: folder, close: () => {} };
        }

        let fd = fs.openSync(root, O_PATH | O_DIRECTORY);
        let real = root;
        for (const part of parts) {
            const parent = fd;
            const child = fdPath(parent) + "/" + part;
            const openChild = () => fs.openSync(child, O_PATH | O_DIRECTORY | O_NOFOLLOW);
            real = pth.join(real, part);
            try {
                try {
                    fd = openChild();
                } catch (err) {
                    if (err.code !== "ENOENT" || !create) throw err;
                    try {
                        fs.mkdirSync(child);
                    } catch (e) {
                        if (e.code !== "EEXIST") throw e;
                    }
                    fd = openChild();
                }
            } catch (err) {
                // not a folder: a file or a symlink
                if (err.code === "ENOTDIR" || err.code === "ELOOP") throw inTheWay(real);
                throw withRealPath(err, child, real);
            } finally {
                fs.closeSync(parent);
            }
        }
        return { path: fdPath(fd), real: folder, close: () => fs.closeSync(fd) };
    }

    function lstat(path) {
        try {
            return fs.lstatSync ? fs.lstatSync(path) : fs.statSync(path);
        } catch (err) {
            if (err.code === "ENOENT") return null;
            throw err;
        }
    }

    // Allow the owner to write to a read-only file
    function makeWritable(path, stat, real) {
        const mode = (stat.mode & 0o777) | 0o200;
        if (isWin) return fs.chmodSync(path, mode);

        let fd;
        try {
            fd = fs.openSync(path, (canPin ? O_PATH : O_RDONLY) | O_NOFOLLOW | O_NONBLOCK);
        } catch (err) {
            // without O_PATH a file that is not readable either can only be changed by its name
            if (canPin || err.code !== "EACCES") throw err;
            return fs.chmodSync(path, mode);
        }
        try {
            const opened = fs.fstatSync(fd);
            if (!opened.isFile() || opened.nlink > 1) throw inTheWay(real);
            if (canPin) fs.chmodSync(fdPath(fd), mode);
            else fs.fchmodSync(fd, mode);
        } finally {
            fs.closeSync(fd);
        }
    }

    // Returns the descriptor of an empty file, or null if an existing file or folder is kept
    function openFile(root, file, overwrite) {
        root = pth.resolve(root);
        file = pth.resolve(file);
        if (file === root) return null;

        const folder = openFolder(root, pth.dirname(file), true);
        let fd;
        try {
            const path = pth.join(folder.path, pth.basename(file));
            let stat = lstat(path);
            let mode;

            if (stat) {
                if (stat.isSymbolicLink()) throw inTheWay(file);
                if (stat.isDirectory() || !overwrite) return null;
                if (!stat.isFile()) throw inTheWay(file);
                if (stat.nlink > 1) {
                    // Writing to a hard link changes the file it shares its content with,
                    // which may be outside of the target. Replace it by a file of its own.
                    fs.unlinkSync(path);
                    mode = stat.mode & 0o777;
                    stat = null;
                }
            }

            // An existing file is not truncated yet, it could have been replaced just now
            const flags = O_WRONLY | O_NOFOLLOW | O_NONBLOCK | (stat ? 0 : O_CREAT | O_EXCL);
            try {
                fd = fs.openSync(path, flags, 0o666); // new files get what the umask allows
            } catch (err) {
                if (!stat || (err.code !== "EACCES" && err.code !== "EPERM")) throw err;
                makeWritable(path, stat, file);
                fd = fs.openSync(path, flags, 0o666);
            }

            if (stat) {
                const opened = fs.fstatSync(fd);
                if (!opened.isFile() || opened.nlink > 1) throw inTheWay(file);
            }
            if (!canPin) {
                filetools.assertPathSafe(root, file);
                // inode numbers are not reliable on Windows and with custom fs modules
                if (!isWin && fs === nodeFs && fs.lstatSync(file).ino !== fs.fstatSync(fd).ino) throw inTheWay(file);
            }

            if (stat) fs.ftruncateSync(fd, 0);
            if (mode !== undefined) fs.fchmodSync(fd, mode);
            return fd;
        } catch (err) {
            if (fd !== undefined) fs.closeSync(fd);
            throw withRealPath(err, folder.path, folder.real);
        } finally {
            folder.close();
        }
    }

    function setTime(fd, time) {
        if (!time) return;
        try {
            // best-effort: an invalid date in the archive or a filesystem that rejects
            // it must not fail extraction of already-written content (issue #379)
            fs.futimesSync(fd, time, time);
        } catch (err) {
            /* ignore timestamp failures */
        }
    }

    return {
        /**
         * Creates a folder at or below root
         * @param {string} root
         * @param {string} path
         * @param {Date} [time]
         */
        makeFolder: function (root, path, time) {
            const folder = openFolder(root, path, true);
            try {
                // in unix timestamp will change if files are later added to folder, but still.
                if (time) fs.utimesSync(folder.path, time, time);
            } catch (err) {
                /* ignore timestamp failures (issue #379) */
            } finally {
                folder.close();
            }
        },

        /**
         * Changes the permissions of a folder below root
         * @param {string} root
         * @param {string} path
         * @param {number} mode
         */
        setFolderMode: function (root, path, mode) {
            const folder = openFolder(root, path, false);
            try {
                fs.chmodSync(folder.path, mode);
            } catch (err) {
                throw withRealPath(err, folder.path, folder.real);
            } finally {
                folder.close();
            }
        },

        /**
         * Writes a file below root, creating missing folders
         * @param {string} root
         * @param {string} path
         * @param {Buffer} content
         * @param {boolean} overwrite
         * @param {number} [mode] - permissions, the default is what the umask allows
         * @param {Date} [time]
         * @returns {boolean} false if an existing file or folder was kept
         */
        writeFile: function (root, path, content, overwrite, mode, time) {
            const fd = openFile(root, path, overwrite);
            if (fd === null) return false;
            try {
                let written = 0;
                while (written < content.length) written += fs.writeSync(fd, content, written, content.length - written, written);
                if (mode) fs.fchmodSync(fd, mode);
                setTime(fd, time);
            } finally {
                fs.closeSync(fd);
            }
            return true;
        },

        /**
         * Same as writeFile, but the content is written asynchronously
         * @param {function(boolean)} callback - false if the file was not written
         */
        writeFileAsync: function (root, path, content, overwrite, mode, time, callback) {
            let fd;
            try {
                fd = openFile(root, path, overwrite);
            } catch (err) {
                return callback(false);
            }
            if (fd === null) return callback(false);

            const finish = (success) => fs.close(fd, () => callback(success));
            const write = (written) => {
                if (written < content.length) {
                    return fs.write(fd, content, written, content.length - written, written, (err, count) => (err ? finish(false) : write(written + count)));
                }
                try {
                    if (mode) fs.fchmodSync(fd, mode);
                } catch (err) {
                    /* the content is complete, some filesystems have no permissions */
                }
                setTime(fd, time);
                finish(true);
            };
            write(0);
        }
    };
};
