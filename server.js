const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir);
}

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
    limits: { fileSize: 10 * 1024 * 1024 } // 最大10MB
});

app.use(express.static('public'));

// 実際のファイルデータ配信用（同意後にアクセスされるURL）
app.use('/raw', express.static(uploadDir));

// 共有URLにアクセスしたときのワンクッション（免責事項）画面
app.get('/files/:filename', (req, res) => {
    // パストラバーサル対策（ファイル名のみ抽出）
    const filename = path.basename(req.params.filename);
    const filePath = path.join(uploadDir, filename);

    if (!fs.existsSync(filePath)) {
        return res.status(404).send(`
            <!DOCTYPE html>
            <html lang="ja">
            <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>404 Not Found</title></head>
            <body style="font-family:sans-serif;text-align:center;padding:60px;background:#f8fafc;color:#334155;">
                <h2>ファイルが見つかりません</h2>
                <p>削除されたか、サーバーの再起動により期限切れになった可能性があります。</p>
                <a href="/" style="color:#4f46e5;">トップページへ戻る</a>
            </body>
            </html>
        `);
    }

    const rawUrl = `/raw/${encodeURIComponent(filename)}`;

    res.send(`
        <!DOCTYPE html>
        <html lang="ja">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>外部ファイル閲覧前の確認</title>
            <style>
                body {
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                    background: linear-gradient(135deg, #f1f5f9 0%, #e2e8f0 100%);
                    min-height: 100vh;
                    margin: 0;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    padding: 20px;
                    box-sizing: border-box;
                }
                .card {
                    background: #ffffff;
                    max-width: 480px;
                    width: 100%;
                    padding: 36px 32px;
                    border-radius: 16px;
                    box-shadow: 0 10px 25px rgba(0, 0, 0, 0.08);
                    text-align: center;
                }
                .icon {
                    font-size: 48px;
                    margin-bottom: 12px;
                }
                h1 {
                    font-size: 20px;
                    color: #0f172a;
                    margin: 0 0 16px;
                }
                .notice {
                    background: #fffbeb;
                    border: 1px solid #fde68a;
                    color: #92400e;
                    padding: 16px;
                    border-radius: 10px;
                    font-size: 14px;
                    line-height: 1.6;
                    text-align: left;
                    margin-bottom: 24px;
                }
                .filename {
                    font-size: 13px;
                    color: #64748b;
                    margin-bottom: 20px;
                    word-break: break-all;
                }
                .btn-primary {
                    display: block;
                    width: 100%;
                    padding: 14px;
                    background: #4f46e5;
                    color: #ffffff;
                    text-decoration: none;
                    font-weight: bold;
                    border-radius: 10px;
                    font-size: 15px;
                    transition: background 0.2s;
                    box-sizing: border-box;
                }
                .btn-primary:hover {
                    background: #4338ca;
                }
                .btn-back {
                    display: inline-block;
                    margin-top: 16px;
                    color: #64748b;
                    font-size: 13px;
                    text-decoration: none;
                }
                .btn-back:hover {
                    text-decoration: underline;
                }
            </style>
        </head>
        <body>
            <div class="card">
                <div class="icon">⚠️</div>
                <h1>閲覧前のご注意（免責事項）</h1>
                <div class="notice">
                    このページはユーザーがアップロードしたファイルを表示します。<br><br>
                    <strong>このページを開いたことによって生じたトラブル・損害・不具合などについて、当サイト運営者は一切の責任を負いません。</strong><br><br>
                    内容をご確認のうえ、自己責任にて閲覧してください。
                </div>
                <div class="filename">対象ファイル: ${filename}</div>
                <a href="${rawUrl}" class="btn-primary">同意してページを開く</a>
                <a href="/" class="btn-back">トップページへ戻る</a>
            </div>
        </body>
        </html>const express = require('express');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static('public'));

// Supabase接続設定
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY;
const supabase = createClient(supabaseUrl, supabaseKey);
const BUCKET_NAME = 'uploads';

// メモリ上でファイルを受け取る設定（最大10MB）
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 }
});

// 削除コードのハッシュ化（安全に照合するため）
function hashCode(code) {
    return crypto.createHash('sha256').update(code).digest('hex').slice(0, 12);
}

// 1. ファイルアップロードAPI
app.post('/upload', upload.single('file'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'ファイルが選択されていません' });
        }

        // 8桁のランダムな削除コードを生成
        const deleteCode = crypto.randomBytes(4).toString('hex');
        const codeHash = hashCode(deleteCode);

        const uniqueId = Date.now() + '-' + Math.round(Math.random() * 1E6);
        const ext = path.extname(req.file.originalname);
        // ファイル名自体にハッシュを含めることで、データベースなしでも削除コードを検証可能にする
        const storedFilename = `${uniqueId}_${codeHash}${ext}`;

        const { error } = await supabase.storage
            .from(BUCKET_NAME)
            .upload(storedFilename, req.file.buffer, {
                contentType: req.file.mimetype,
                upsert: false
            });

        if (error) throw error;

        const fileUrl = `${req.protocol}://${req.get('host')}/files/${storedFilename}`;
        res.json({ url: fileUrl, deleteCode: deleteCode });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'アップロードに失敗しました' });
    }
});

// 2. ファイル削除API
app.post('/delete', async (req, res) => {
    try {
        const { url, deleteCode } = req.body;
        if (!url || !deleteCode) {
            return res.status(400).json({ error: 'URLと削除コードの両方を入力してください' });
        }

        // URLからファイル名を抽出
        const parsedUrl = new URL(url.trim());
        const filename = path.basename(parsedUrl.pathname);

        // ファイル名からハッシュ部分を取り出して照合
        const match = filename.match(/^\d+-\d+_([a-f0-9]{12})/);
        if (!match) {
            return res.status(400).json({ error: '無効なURL形式です' });
        }

        const expectedHash = match[1];
        if (hashCode(deleteCode.trim()) !== expectedHash) {
            return res.status(403).json({ error: '削除コードが間違っています' });
        }

        const { error } = await supabase.storage
            .from(BUCKET_NAME)
            .remove([filename]);

        if (error) throw error;

        res.json({ message: 'ファイルを完全に削除しました' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: '削除処理に失敗しました（URLが正しいか確認してください）' });
    }
});

// 3. 実際のファイルデータを配信するエンドポイント（HTMLもそのままブラウザで表示）
app.get('/raw/:filename', async (req, res) => {
    try {
        const filename = path.basename(req.params.filename);
        const { data, error } = await supabase.storage
            .from(BUCKET_NAME)
            .download(filename);

        if (error || !data) {
            return res.status(404).send('ファイルが見つかりません');
        }

        const arrayBuffer = await data.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);

        res.setHeader('Content-Type', data.type || 'application/octet-stream');
        res.send(buffer);
    } catch (err) {
        res.status(500).send('読み込みエラー');
    }
});

// 4. 共有URLにアクセスしたときの免責事項ワンクッション画面
app.get('/files/:filename', async (req, res) => {
    const filename = path.basename(req.params.filename);

    // ファイルが存在するか確認
    const { data, error } = await supabase.storage
        .from(BUCKET_NAME)
        .list('', { search: filename });

    const exists = data && data.some(item => item.name === filename);

    if (error || !exists) {
        return res.status(404).send(`
            <!DOCTYPE html>
            <html lang="ja">
            <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>404 Not Found</title></head>
            <body style="font-family:sans-serif;text-align:center;padding:60px;background:#f8fafc;color:#334155;">
                <h2>ファイルが見つかりません</h2>
                <p>すでに削除されたか、URLが間違っています。</p>
                <a href="/" style="color:#4f46e5;">トップページへ戻る</a>
            </body>
            </html>
        `);
    }

    const rawUrl = `/raw/${encodeURIComponent(filename)}`;

    res.send(`
        <!DOCTYPE html>
        <html lang="ja">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>外部ファイル閲覧前の確認</title>
            <style>
                body {
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                    background: linear-gradient(135deg, #f1f5f9 0%, #e2e8f0 100%);
                    min-height: 100vh;
                    margin: 0;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    padding: 20px;
                    box-sizing: border-box;
                }
                .card {
                    background: #ffffff;
                    max-width: 480px;
                    width: 100%;
                    padding: 36px 32px;
                    border-radius: 16px;
                    box-shadow: 0 10px 25px rgba(0, 0, 0, 0.08);
                    text-align: center;
                }
                .icon { font-size: 48px; margin-bottom: 12px; }
                h1 { font-size: 20px; color: #0f172a; margin: 0 0 16px; }
                .notice {
                    background: #fffbeb;
                    border: 1px solid #fde68a;
                    color: #92400e;
                    padding: 16px;
                    border-radius: 10px;
                    font-size: 14px;
                    line-height: 1.6;
                    text-align: left;
                    margin-bottom: 24px;
                }
                .filename {
                    font-size: 13px;
                    color: #64748b;
                    margin-bottom: 20px;
                    word-break: break-all;
                }
                .btn-primary {
                    display: block;
                    width: 100%;
                    padding: 14px;
                    background: #4f46e5;
                    color: #ffffff;
                    text-decoration: none;
                    font-weight: bold;
                    border-radius: 10px;
                    font-size: 15px;
                    transition: background 0.2s;
                    box-sizing: border-box;
                }
                .btn-primary:hover { background: #4338ca; }
                .btn-back {
                    display: inline-block;
                    margin-top: 16px;
                    color: #64748b;
                    font-size: 13px;
                    text-decoration: none;
                }
                .btn-back:hover { text-decoration: underline; }
            </style>
        </head>
        <body>
            <div class="card">
                <div class="icon">⚠️</div>
                <h1>閲覧前のご注意（免責事項）</h1>
                <div class="notice">
                    このページはユーザーがアップロードしたファイルを表示します。<br><br>
                    <strong>このページを開いたことによって生じたトラブル・損害・不具合などについて、当サイト運営者は一切の責任を負いません。</strong><br><br>
                    内容をご確認のうえ、自己責任にて閲覧してください。
                </div>
                <div class="filename">対象ファイル: ${filename}</div>
                <a href="${rawUrl}" class="btn-primary">同意してページを開く</a>
                <a href="/" class="btn-back">トップページへ戻る</a>
            </div>
        </body>
        </html>
    `);
});

app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
    `);
});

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
