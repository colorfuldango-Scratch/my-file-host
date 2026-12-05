const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

// 保存先フォルダの作成
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir);
}

// ファイル保存の設定（元の拡張子を維持しつつランダムな名前を付与）
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        const ext = path.extname(file.originalname);
        cb(null, uniqueSuffix + ext);
    }
});

const upload = multer({ 
    storage: storage,
    limits: { fileSize: 10 * 1024 * 1024 } // 最大10MBまで
});

// トップページ（アップロード画面）
app.use(express.static('public'));

// アップロードされたファイルをURLで直接公開する設定
// 例: https://あなたのアプリ.onrender.com/files/123456.html
app.use('/files', express.static(uploadDir));

// アップロードAPI
app.post('/upload', upload.single('file'), (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'ファイルが選択されていません' });
    }
    const fileUrl = `${req.protocol}://${req.get('host')}/files/${req.file.filename}`;
    res.json({ url: fileUrl });
});

app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
