const express = require('express');

function expressApp() {
    const app = express();
    const multer = require('multer');


    const storage = multer.diskStorage({
        destination: function (req, file, cb) {
            cb(null, 'uploads/'); // Save files to 'uploads/' directory
        },
        filename: function (req, file, cb) {
            cb(null, file.originalname); // Unique filename
        }
    });
    const upload = multer({ storage });

    app.get('/', (req, res) => {
        res.send('Hello, World!');
    });
    app.post('/api/upload', upload.single('file'), (req, res) => { res.json(req.file); });

    const port = 3000;
    app.listen(port, () => {
        console.log(`Server running on http://localhost:${port}`);
    });
}

expressApp();