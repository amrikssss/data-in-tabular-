const express = require('express');
const multer = require('multer');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const vision = require('@google-cloud/vision'); // ✅ Vision only
const XLSX = require('xlsx');
const mammoth = require('mammoth');
const { parse } = require('csv-parse/sync');

const app = express();

// Enable CORS for frontend origin
app.use(cors({
    origin: 'http://localhost:3000', // Change to your React app origin
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
    credentials: true,
}));

app.use(express.json());

// Upload directory setup
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir);

// Multer setup for file uploads
const upload = multer({ dest: uploadDir, limits: { fileSize: 10 * 1024 * 1024 } });

// ✅ Google Vision client setup
const visionClient = new vision.ImageAnnotatorClient({
  // If you prefer explicit key file (not recommended for prod):
  // keyFilename: path.join(__dirname, 'vision-key.json')
});

// ✅ OCR function using Google Vision
async function ocrImageWithVision(filePath) {
    const [result] = await visionClient.documentTextDetection(filePath);
    if (result && result.fullTextAnnotation && result.fullTextAnnotation.text) {
        return result.fullTextAnnotation.text;
    }
    if (result && result.textAnnotations && result.textAnnotations.length > 0) {
        return result.textAnnotations[0].description || '';
    }
    return '';
}

function processOCRText(text) {
    // Split into tokens
    const tokens = text
        .replace(/[:,]/g, ' ')
        .split(/\s+/)
        .map(t => t.trim())
        .filter(Boolean);

    // Known key mappings
    const keyMappings = {
        plant: "Plant",
        batch: "Batch",
        heatno: "Heat No",
        c: "C",
        mn: "Mn",
        si: "Si",
        p: "P",
        al: "Al",
        alsol: "Al (Sol)",
        nb: "Nb",
        v: "V",
        ti: "Ti",
        mo: "Mo",
        cu: "Cu",
        ni: "Ni",
        n: "N",
        b: "B",
        ca: "Ca",
        aln: "Al/N",
        cunig: "Cu+Ni+G",
        nbvti: "Nb+V+Ti",
        nbv: "Nb+V",
        cuni: "Cu+Ni",
        ceiiw: "CEIIW",
        cepcm: "CEPCM"
    };

    const normalize = str =>
        str.toLowerCase()
           .replace(/\s+/g, '')
           .replace(/[\(\)\/+]/g, '');

    const tableData = {};

    for (let i = 0; i < tokens.length; i++) {
        const tokenNorm = normalize(tokens[i]);
        if (keyMappings[tokenNorm]) {
            let value = tokens[i + 1] || "";

            // Special handling for CEPCM (multiple values)
            if (keyMappings[tokenNorm] === "CEPCM") {
                if (!tableData["CEPCM"]) tableData["CEPCM"] = [];
                tableData["CEPCM"].push(value.replace(/[:]/g, '.')); // fix 99:5187 → 99.5187
            } else {
                tableData[keyMappings[tokenNorm]] = value.replace(/[:]/g, '.'); // fix 10:067 → 10.067
            }
        }
    }

    return tableData;
}


// Parse chemical data text into object
function parseChemicalData(text) {
    const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
    const data = {};
    lines.forEach(line => {
        const tokens = line.split(/\s{2,}|\t+/).filter(Boolean);
        for (let i = 0; i < tokens.length - 1; i += 2) {
            const key = normalizeKey(tokens[i]);
            const value = tokens[i + 1];
            data[key] = value;
        }
    });
    return data;
}

function normalizeKey(key) {
    return key.toLowerCase()
        .replace(/\s*\(sol\)/g, '_sol')
        .replace(/\s+/g, '_')
        .replace(/[()+\/+-]/g, '')
        .replace(/[^a-z0-9_]/g, '');
}

// Extract key chemical composition values from raw OCR text
function extractCompositionFromOCR(text) {
    const baseRow = {
        id: 1,
        plant: '',
        batch: '',
        heat_no: '',
        report_type: '',
        c: null,
        mn: null,
        si: null,
        s: null,
        p: null
    };

    const cleaned = text.replace(/[,:]/g, ' ');
    const tokens = cleaned.split(/\s+/).map(t => t.trim()).filter(Boolean);

    const keyMap = {
        c: 'c',
        mn: 'mn',
        si: 'si',
        s: 's',
        p: 'p'
    };

    const isNumber = (val) => /^(?:\d+\.?\d*|\d*\.\d+)$/.test(val);

    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i].toLowerCase();
        if (keyMap[token]) {
            let candidate = tokens[i + 1] || '';
            if (!isNumber(candidate) && tokens[i + 2] && isNumber(tokens[i + 2])) {
                candidate = tokens[i + 2];
            }
            if (isNumber(candidate)) {
                baseRow[keyMap[token]] = parseFloat(candidate);
            }
        }
    }

    return baseRow;
}

// Upload route
app.post('/upload', upload.single('file'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded' });
        }

        const ext = path.extname(req.file.originalname).toLowerCase();
        let extractedData;

        if (['.jpg', '.jpeg', '.png'].includes(ext)) {
            // ✅ Use Google Vision
            const text = await ocrImageWithVision(req.file.path);
            console.log('Vision OCR text:', text);
            extractedData = [processOCRText(text)];
            console.log('Processed OCR data:', extractedData);
        } else if (['.xlsx', '.xls'].includes(ext)) {
            const workbook = XLSX.readFile(req.file.path);
            const sheet = workbook.Sheets[workbook.SheetNames[0]];
            extractedData = XLSX.utils.sheet_to_json(sheet);
        } else if (ext === '.csv') {
            const fileContent = fs.readFileSync(req.file.path, 'utf8');
            extractedData = parse(fileContent, { columns: true, skip_empty_lines: true });
        } else if (['.doc', '.docx'].includes(ext)) {
            const result = await mammoth.extractRawText({ path: req.file.path });
            extractedData = parseChemicalData(result.value);
        } else {
            return res.status(400).json({ error: 'Unsupported file type' });
        }

        if (fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);

        res.setHeader('Content-Type', 'application/json');
        return res.json({ data: extractedData });

    } catch (error) {
        console.error('Upload error:', error);
        if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
        return res.status(500).json({ error: error.message });
    }
});

// Health check endpoint
app.get('/health', (req, res) => {
    res.json({ ok: true });
});

// Save data endpoint
app.post('/save', (req, res) => {
    res.json({ success: true, received: req.body });
});

// Start server
app.listen(3000, () => {
    console.log('Backend running on http://localhost:3000');
});
