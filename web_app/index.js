const express = require('express');
const app = express();
const fs = require('fs');
const fsExtra = require('fs-extra');
const path = require('path');
const util = require('util');
const EventEmitter = require('events');
//const { WebSocketServer } = require('ws');
const expressWs = require('express-ws')(app);
const { spawn} = require('child_process');

const port = 3000;

let currentSourceFolder = '';

app.use(express.json());

const ErrorCodes = Object.freeze({
    FILE_ALREADY_EXISTS_AND_ITS_IDENTICAL: 1,
});

// Enable CORS middleware
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', 'http://localhost:8080'); // Update with the correct origin of your HTML page
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
    next();
});

// // Serve static files from the 'public' directory
app.use(express.static(path.join(__dirname, 'public')));

// Route to serve index.html for the root URL
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.post('/processFiles', (req, res) => {
    currentSourceFolder = req.body.sourceFolder;
    const {outputFolder, videoFolder} = req.body;

    if (!currentSourceFolder || !outputFolder) {
        return res.status(400).json({error: 'Both sourceFolder and outputFolder are required.'});
    }

    // Read files in the source folder
    fs.readdir(currentSourceFolder, async (err, files) => {
        if (err) {
            return res.status(500).json({error: 'Error reading source folder.'});
        }

        // Process each file
        const processedFiles = await Promise.all(
            files.filter((fileName) => {
                return fileName.match(/\.(jpg|jpeg|png|dng|mp4|mov)$/i);
            }).map(async (fileName) => {
                let result = {};
                let output_path = '';
                const extension = path.extname(fileName);
                const {year, month, day, hours, minutes, seconds, isBlob} = parseFileName(fileName);

                if ((extension === '.mp4' || extension === '.mov') && videoFolder) {
                    output_path = `${year} video/`;
                } else {
                    output_path = path.join(`${year}.${month}`, `${year}.${month}.${day}`);
                }

                result = {
                    origin_name: fileName,
                    path: {
                        year,
                        month,
                        day,
                        hours,
                        minutes,
                        seconds,
                        extension
                    },
                    source_path_log: path.join(currentSourceFolder, fileName),
                    source_path: currentSourceFolder,
                    output_path_log: path.join(outputFolder, year, output_path, fileName),
                    output_path: path.join(outputFolder, year, output_path),
                }

                if (isBlob) {
                    result.blob = await getImageBlob(path.join(currentSourceFolder, fileName));
                }

                // console.log(result.origin_name, result.output_path_log);

                return result;
            })
        );

        const totalFiles = processedFiles.length;

        res.json({totalFiles, files: processedFiles});
    })
});

app.post('/moveFile', (req, res) => {
    const {file} = req.body;

    let result = {
        success: false
    };

    // Check if the destination file already exists
    fsExtra.pathExists(file.output_path_log, async (err, exists) => {
        if (err) {
            console.error(`Error checking file existence: ${err.message}`);
            result.message = err.message;
            return res.json(result);
        } else {
            if (exists) {
                if (areFilesEqual(file.source_path_log, file.output_path_log)) {
                    const message = `File ${file.output_path_log} already exists and is identical.`;
                    console.log(message);
                    result.message = message;
                    result.error_code = ErrorCodes.FILE_ALREADY_EXISTS_AND_ITS_IDENTICAL;
                    return res.json(result);
                } else {
                    let message = `File ${file.output_path_log} already exists and is different.`;
                    console.log(message);

                    // If the file already exists, generate a unique name for the destination
                    // const timestamp = new Date().toISOString().replace(/:/g, '-');
                    const filesInCurrentFolder = await fs.promises.readdir(path.dirname(file.output_path_log)); // actually, we need to find files with the same name
                    const filePostfix = filesInCurrentFolder.length + 1 < 10 ? `0${filesInCurrentFolder.length + 1}` : filesInCurrentFolder.length + 1;
                    // file.output_path_log -> //Volumes/MyPassport/test/2021/2021.02/2021.02.01/2021-02-01 01.jpg
                    const oldFileName = path.basename(file.output_path_log, path.extname(file.output_path_log));
                    // const output_path_new_filename = path.join(path.dirname(file.output_path_log), `${oldFileName}.${timestamp}${path.extname(file.output_path_log)}`); // will create a new file which is probably already there
                    const output_path_new_filename = path.join(path.dirname(file.output_path_log), `${oldFileName} ${filePostfix}${path.extname(file.output_path_log)}`); // will create a new file which is probably already there
                    // console.log(output_path_new_filename);
                    file.output_path_log = output_path_new_filename;

                    const messageMoveFile = await moveFile(file);
                    result.success = true;
                    result.message = `${message}`;
                    return res.json(result);
                }
            } else {
                let message = `File ${path.basename(file.output_path_log, path.extname(file.output_path_log))} does not exist on ${file.output_path_log}.`;
                console.log(message);
                const messageMoveFile = await moveFile(file);
                result.success = messageMoveFile.success;
                result.message = `${message};${err || ''};${messageMoveFile.message}`;
                return res.json(result);
            }
        }
    });
});

app.post('/copyFile', (req, res) => {
    const {file} = req.body;

    let result = {
        success: false
    };

    fsExtra.pathExists(file.output_path_log, async (err, exists) => {
        if (err) {
            console.error(`Error checking file existence: ${err.message}`);
            result.message = err.message;
            return res.json(result);
        }

        if (exists) {
            if (areFilesEqual(file.source_path_log, file.output_path_log)) {
                const message = `File ${file.output_path_log} already exists and is identical.`;
                console.log(message);
                result.message = message;
                result.error_code = ErrorCodes.FILE_ALREADY_EXISTS_AND_ITS_IDENTICAL;
                return res.json(result);
            } else {
                const message = `File ${file.output_path_log} already exists and is different.`;
                console.log(message);

                const filesInCurrentFolder = await fs.promises.readdir(path.dirname(file.output_path_log));
                const filePostfix = filesInCurrentFolder.length + 1 < 10 ? `0${filesInCurrentFolder.length + 1}` : filesInCurrentFolder.length + 1;
                const oldFileName = path.basename(file.output_path_log, path.extname(file.output_path_log));
                const output_path_new_filename = path.join(path.dirname(file.output_path_log), `${oldFileName} ${filePostfix}${path.extname(file.output_path_log)}`);
                file.output_path_log = output_path_new_filename;

                const messageCopyFile = await copyFile(file);
                result.success = messageCopyFile.success;
                result.message = `${message}; ${messageCopyFile.message}`;
                return res.json(result);
            }
        } else {
            const message = `File ${path.basename(file.output_path_log, path.extname(file.output_path_log))} does not exist on ${file.output_path_log}.`;
            console.log(message);
            const messageCopyFile = await copyFile(file);
            result.success = messageCopyFile.success;
            result.message = `${message}; ${messageCopyFile.message}`;
            return res.json(result);
        }
    });
});

app.post('/removeFile', (req, res) => {
    const {file} = req.body;
    let result = {
        success: false
    };

    fsExtra.remove(file.source_path_log, async (err) => {
        if (err) {
            console.error(`Error removing file: ${err.message}`);
            result.message = err.message;
            return res.json(result);
        } else {
            console.log(`File ${file.source_path_log} removed successfully.`);
            result.success = true;
            return res.json(result);
        }
    });
});

app.post('/getBlobImage', async (req,res) => {
    return res.json({blob: await getImageBlob(req.body.src)});
});

app.post('/dotClean', async (req,res) => {
    await dotClean(req.body.path);
    return res.json({"success": true});
});

function areFilesEqual(path1, path2) {
    try {
        const content1 = fs.readFileSync(path1, 'utf-8');
        const content2 = fs.readFileSync(path2, 'utf-8');
        return content1 === content2;
    } catch (error) {
        // Handle errors such as file not found, permission issues, etc.
        console.error(`Error comparing files: ${error.message}`);
        return false;
    }
}

function inRange(val, min, max) {
    const num = Number(val);
    return Number.isInteger(num) && num >= min && num <= max;
}

// Function to parse the file name and extract year, month, and day
function parseFileName(fileName) {
    const FILE_DATE_REGEX =
        /(?:(\d{4})-(\d{2})-(\d{2})(?: (\d{2})\.(\d{2})\.(\d{2}))?|(?:IMG_|[Cc]ollage_)(\d{4})(\d{2})(\d{2})(?:_(\d{2})(\d{2})(\d{2}))?(?:_.*)?|(\d{4})\.(\d{2})\.(\d{2})|(\d{8})_(\d{6})|IMG-(\d{8})-WA(\d+))/;

    const MIN_YEAR = 1900;

    const maxYear = new Date().getFullYear();
    const fallback = {
        year: '0000',
        month: '00',
        day: '00',
        hours: '00',
        minutes: '00',
        seconds: '00',
        isBlob: true,
    };

    if (typeof fileName !== 'string' || !fileName) {
        return fallback;
    }

    const m = fileName.match(FILE_DATE_REGEX);
    if (!m) {
        return fallback;
    }

    let year = '';
    let month = '';
    let day = '';
    let hours = '00';
    let minutes = '00';
    let seconds = '00';

    if (m[1]) {
        // YYYY-MM-DD [HH.MM.SS]
        [year, month, day] = [m[1], m[2], m[3]];
        hours = m[4] ?? '00';
        minutes = m[5] ?? '00';
        seconds = m[6] ?? '00';
    } else if (m[7]) {
        // IMG_ / Collage_ / collage_
        [year, month, day] = [m[7], m[8], m[9]];
        hours = m[10] ?? '00';
        minutes = m[11] ?? '00';
        seconds = m[12] ?? '00';
    } else if (m[13]) {
        // YYYY.MM.DD
        [year, month, day] = [m[13], m[14], m[15]];
    } else if (m[16]) {
        // YYYYMMDD_HHMMSS
        year = m[16].slice(0, 4);
        month = m[16].slice(4, 6);
        day = m[16].slice(6, 8);
        hours = m[17].slice(0, 2);
        minutes = m[17].slice(2, 4);
        seconds = m[17].slice(4, 6);
    } else if (m[18]) {
        // IMG-YYYYMMDD-WA...
        year = m[18].slice(0, 4);
        month = m[18].slice(4, 6);
        day = m[18].slice(6, 8);
    }

    return {
        year: inRange(year, MIN_YEAR, maxYear) ? year : '0000',
        month: inRange(month, 1, 12) ? month : '00',
        day: inRange(day, 1, 31) ? day : '00',
        hours: inRange(hours, 0, 23) ? hours : '00',
        minutes: inRange(minutes, 0, 59) ? minutes : '00',
        seconds: inRange(seconds, 0, 59) ? seconds : '00',
        isBlob: false,
    };
}

async function getImageBlob(path) {
    let base64Data = null;

    try {
        // Read the image file synchronously
        const data = fs.readFileSync(path);

        // Convert the binary data to Base64-encoded string
        base64Data = Buffer.from(data).toString('base64');
    } catch (err) {
        console.error('Error reading the file:', err);
    }

    // console.log(path);
    return base64Data;
}

async function moveFile(file) {
    const moveFileAsync = util.promisify(fsExtra.move);
    let result = {
        success: false
    };

    try {
        await moveFileAsync(file.source_path_log, file.output_path_log);
        const message = `File moved from ${file.source_path_log} to ${file.output_path_log} successfully`;
        console.log(message);
        result.success = true;
        result.message = message;
    } catch (err) {
        const message = `Error moving file: ${err.message}`;
        console.error(message);
        result.message = `${message}; ${err.message}`;
    }

    return result;
}

async function copyFile(file) {
    const copyFileAsync = util.promisify(fsExtra.copy);
    let result = {
        success: false
    };

    try {
        await copyFileAsync(file.source_path_log, file.output_path_log);
        const message = `File copied from ${file.source_path_log} to ${file.output_path_log} successfully`;
        console.log(message);
        result.success = true;
        result.message = message;
    } catch (err) {
        const message = `Error copying file: ${err.message}`;
        console.error(message);
        result.message = `${message}; ${err.message}`;
    }

    return result;
}

async function dotClean(path) {
    // Execute dot_clean command with arguments
    const dotCleanProcess = spawn('dot_clean', [path]);

    dotCleanProcess.stdout.on('data', (data) => {
        console.log(`stdout: ${data}`);
    });

    dotCleanProcess.stderr.on('data', (data) => {
        console.error(`stderr: ${data}`);
    });

    dotCleanProcess.on('close', (code) => {
        console.log(`dot_clean process exited with code ${code}`);
    });

    dotCleanProcess.on('error', (err) => {
        console.error(`Error executing dot_clean: ${err}`);
    });
}

// region ScanFolder/scanDirectory
// const webSocetPort = 3000;
const IGNORE_SYSTEM_FOLDERS = new Set([
    '.trashes',
    '.spotlight-v100',
    '.fseventsd',
    '.temporaryitems',
    'system volume information',
    '$recycle.bin',
]);
class FolderScanner extends EventEmitter {
    async scanDirectory(sourcePath, outputPath = '') {
        const baseName = path.basename(sourcePath).toLowerCase();
        if (IGNORE_SYSTEM_FOLDERS.has(baseName)) {
            return;
        }

        console.log(`Scanning directory: ${sourcePath}`);
        let dirs;
        try {
            dirs = await fs.promises.readdir(sourcePath, { withFileTypes: true });
        } catch (err) {
            this.emit('error', { message: err.message, stack: err.stack });
            console.error(`Error reading directory ${sourcePath}:`, err.message);
            return;
        }

        await Promise.all(
            dirs.map(async (item) => {
                const itemPath = path.join(sourcePath, item.name);
                if (item.isDirectory()) {
                    if (IGNORE_SYSTEM_FOLDERS.has(item.name.toLowerCase())) {
                        return;
                    }
                    const result = { name: item.name, type: 'directory', path: itemPath };
                    this.emit('progress', result);
                    await this.scanDirectory(itemPath, outputPath);
                } else {
                    if (item.name.startsWith('._')) {
                        return;
                    }

                    let output_path = '';
                    const extension = path.extname(item.name).toLowerCase();
                    const { year, month, day, hours, minutes, seconds, isBlob } = parseFileName(item.name);

                    const outputFileName = `${year}-${month}-${day} ${hours}.${minutes}.${seconds}${extension}`;

                    if (extension === '.mp4' || extension === '.mov') {
                        output_path = `${year} video`;
                    } else {
                        output_path = path.join(`${year}.${month}`, `${year}.${month}.${day}`);
                    }

                    const result = {
                        origin_name: item.name,
                        path: {
                            year,
                            month,
                            day,
                            hours,
                            minutes,
                            seconds,
                            extension,
                        },
                        source_path_log: itemPath,
                        output_path_log: path.join(outputPath, year, output_path, outputFileName),
                    };
                    this.emit('progress', result);
                }
            })
        );
    }

    async startScan(sourcePath, outputPath) {
        this.emit('start', { path: sourcePath });
        console.log('Scanning started...');
        await this.scanDirectory(sourcePath, outputPath);
        this.emit('end', { path: sourcePath });
        console.log('Scanning ended.');
    }
}

// WebSocket server setup
// const server = new WebSocketServer({ port: webSocetPort });

// server.on('connection', (ws) => {
//     console.log('Client connected');
//     const folderScanner = new FolderScanner();
//
//     folderScanner.on('progress', (data) => {
//         ws.send(JSON.stringify({ type: 'progress', data }));
//     });
//
//     folderScanner.on('error', (error) => {
//         ws.send(JSON.stringify({ type: 'error', error }));
//     });
//
//     folderScanner.on('start', (data) => {
//         ws.send(JSON.stringify({ type: 'start', data }));
//     });
//
//     folderScanner.on('end', (data) => {
//         ws.send(JSON.stringify({ type: 'end', data }));
//     });
//
//     ws.on('message', (message) => {
//         const { type, sourcePath, outputPath } = JSON.parse(message);
//         if (type === 'startScan') {
//             folderScanner.startScan(sourcePath, outputPath);
//         }
//     });
//
//     ws.on('close', () => {
//         console.log('Client disconnected');
//     });
// });
app.ws('/websocket', (ws, req) => {
    // ws.on('message', (msg) => {
    //     console.log('Received:', msg);
    //     ws.send('Message received');
    // });
    const folderScanner = new FolderScanner();

    folderScanner.on('progress', (data) => {
        ws.send(JSON.stringify({ type: 'progress', data }));
    });

    folderScanner.on('error', (error) => {
        ws.send(JSON.stringify({ type: 'error', error }));
    });

    folderScanner.on('start', (data) => {
        ws.send(JSON.stringify({ type: 'start', data }));
    });

    folderScanner.on('end', (data) => {
        ws.send(JSON.stringify({ type: 'end', data }));
    });

    ws.on('message', (message) => {
        const { type, sourcePath, outputPath } = JSON.parse(message);
        if (type === 'startScan') {
            folderScanner.startScan(sourcePath, outputPath);
        }
    });

    ws.on('close', () => {
        console.log('Server disconnected');
    });
});

// endregion

app.listen(port, () => {
    console.log(`Server listening at http://localhost:${port}`);
});
