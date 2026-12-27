const express = require('express');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static('public'));

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_KEY;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin1234';
const supabase = createClient(supabaseUrl, supabaseKey);
const BUCKET_NAME = 'uploads';

// 自動休止する容量ライン（950MB）
const MAX_STORAGE_BYTES = 950 * 1024 * 1024;

// 1ファイル最大50MBまで許可
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 50 * 1024 * 1024 }
});

function hashText(text) {
    return crypto.createHash('sha256').update(String(text)).digest('hex');
}

// 日本語ファイル名の文字化け（Latin-1 → UTF-8）を復元
function decodeOriginalName(rawName) {
    try {
        return Buffer.from(rawName, 'latin1').toString('utf8');
    } catch (e) {
        return rawName;
    }
}

// HTMLインジェクション防止用の簡易エスケープ
function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// バケット全体の現在の使用容量（バイト）を計算
async function getBucketUsageBytes() {
    let totalBytes = 0;
    const folders = ['', 'meta', 'system'];

    for (const folder of folders) {
        let offset = 0;
        const limit = 1000;
        while (true) {
            const { data, error } = await supabase.storage
                .from(BUCKET_NAME)
                .list(folder, { limit, offset });

            if (error || !data || data.length === 0) break;

            for (const item of data) {
                if (item.metadata && typeof item.metadata.size === 'number') {
                    totalBytes += item.metadata.size;
                }
            }
            if (data.length < limit) break;
            offset += limit;
        }
    }
    return totalBytes;
}

// ルート直下のアップロード済みファイル一覧を取得
async function listRootFiles() {
    const files = [];
    let offset = 0;
    const limit = 1000;

    while (true) {
        const { data, error } = await supabase.storage
            .from(BUCKET_NAME)
            .list('', { limit, offset, sortBy: { column: 'created_at', order: 'desc' } });

        if (error || !data || data.length === 0) break;

        for (const item of data) {
            if (item.metadata && typeof item.metadata.size === 'number' && item.name !== '.emptyFolderPlaceholder') {
                files.push(item);
            }
        }
        if (data.length < limit) break;
        offset += limit;
    }
    return files;
}

async function saveMeta(filename, meta) {
    const metaBuffer = Buffer.from(JSON.stringify(meta), 'utf-8');
    await supabase.storage
        .from(BUCKET_NAME)
        .upload(`meta/${filename}.json`, metaBuffer, {
            contentType: 'application/json',
            upsert: true
        });
}

async function getMeta(filename) {
    const { data, error } = await supabase.storage
        .from(BUCKET_NAME)
        .download(`meta/${filename}.json`);
    if (error || !data) return null;
    try {
        const text = await data.text();
        return JSON.parse(text);
    } catch (e) {
        return null;
    }
}

async function deleteFileAndMeta(filename) {
    await supabase.storage.from(BUCKET_NAME).remove([filename, `meta/${filename}.json`]);
}

async function getRequests() {
    const { data, error } = await supabase.storage
        .from(BUCKET_NAME)
        .download('system/delete_requests.json');
    if (error || !data) return [];
    try {
        const text = await data.text();
        return JSON.parse(text);
    } catch (e) {
        return [];
    }
}

async function saveRequests(requests) {
    const buf = Buffer.from(JSON.stringify(requests, null, 2), 'utf-8');
    await supabase.storage
        .from(BUCKET_NAME)
        .upload('system/delete_requests.json', buf, {
            contentType: 'application/json',
            upsert: true
        });
}

// HTMLページ用ルーティング
app.get('/delete', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'delete.html'));
});

app.get('/manage', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'manage.html'));
});

app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

// Renderスリープ防止用の超軽量エンドポイント（Supabaseにはアクセスしない）
app.get('/ping', (req, res) => {
    res.send('ok');
});

// 0. サーバーのアップロード受付状態・容量確認API
app.get('/api/status', async (req, res) => {
    try {
        const usedBytes = await getBucketUsageBytes();
        const paused = usedBytes >= MAX_STORAGE_BYTES;
        res.json({
            paused: paused,
            usedMB: (usedBytes / (1024 * 1024)).toFixed(1),
            maxMB: Math.round(MAX_STORAGE_BYTES / (1024 * 1024))
        });
    } catch (err) {
        res.json({ paused: false, usedMB: '0.0', maxMB: 950 });
    }
});

// 1. ファイルアップロードAPI
app.post('/upload', upload.single('file'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'ファイルが選択されていません' });
        }

        // 容量制限チェック
        const usedBytes = await getBucketUsageBytes();
        if (usedBytes >= MAX_STORAGE_BYTES) {
            return res.status(503).json({
                paused: true,
                error: 'サーバーの保存容量が上限に達したため、新規アップロードを自動的に休止しています。'
            });
        }
        if (usedBytes + req.file.size > MAX_STORAGE_BYTES) {
            return res.status(503).json({
                paused: true,
                error: 'このファイルを追加すると保存容量の上限を超えるため、アップロードを停止しました。'
            });
        }

        const { expireType, expireDays, displayMode } = req.body;

        let expiresAt = null;
        if (expireType === 'days') {
            const days = parseInt(expireDays, 10);
            if (isNaN(days) || days < 1 || days > 120) {
                return res.status(400).json({ error: '公開日数は1〜120日の間で指定してください' });
            }
            expiresAt = Date.now() + days * 24 * 60 * 60 * 1000;
        }

        const mode = displayMode === 'download' ? 'download' : 'inline';
        const deleteCode = crypto.randomBytes(4).toString('hex');
        const ownerPassword = crypto.randomBytes(6).toString('hex');

        const originalName = decodeOriginalName(req.file.originalname);
        const uniqueId = Date.now() + '-' + Math.round(Math.random() * 1E6);
        const ext = path.extname(originalName).toLowerCase();
        const storedFilename = `${uniqueId}${ext}`;

        const { error } = await supabase.storage
            .from(BUCKET_NAME)
            .upload(storedFilename, req.file.buffer, {
                contentType: req.file.mimetype,
                upsert: false
            });

        if (error) {
            if (error.statusCode === '413' || (error.message && error.message.toLowerCase().includes('quota'))) {
                return res.status(503).json({
                    paused: true,
                    error: 'ストレージ容量の上限に達したため、アップロードを休止しました。'
                });
            }
            throw error;
        }

        const meta = {
            filename: storedFilename,
            originalName: originalName,
            mimeType: req.file.mimetype,
            displayMode: mode,
            deleteCodeHash: hashText(deleteCode),
            ownerPasswordHash: hashText(ownerPassword),
            expiresAt: expiresAt,
            createdAt: Date.now()
        };
        await saveMeta(storedFilename, meta);

        const baseUrl = `${req.protocol}://${req.get('host')}`;
        res.json({
            url: `${baseUrl}/files/${storedFilename}`,
            deleteCode: deleteCode,
            ownerPassword: ownerPassword,
            expiresAt: expiresAt
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'アップロードに失敗しました' });
    }
});

// 2. 削除コードを使った即時削除API
app.post('/api/delete', async (req, res) => {
    try {
        const { url, deleteCode } = req.body;
        if (!url || !deleteCode) {
            return res.status(400).json({ error: 'URLと削除コードの両方を入力してください' });
        }

        const parsedUrl = new URL(url.trim());
        const filename = path.basename(parsedUrl.pathname);
        const meta = await getMeta(filename);

        if (!meta) {
            return res.status(404).json({ error: '指定されたファイルが見つかりません' });
        }

        if (!meta.deleteCodeHash) {
            return res.status(403).json({ error: 'このファイルの削除コードは無効化されています' });
        }

        if (hashText(deleteCode.trim()) !== meta.deleteCodeHash) {
            return res.status(403).json({ error: '削除コードが間違っています' });
        }

        await deleteFileAndMeta(filename);
        res.json({ message: 'ファイルを完全に削除しました' });
    } catch (err) {
        res.status(400).json({ error: 'URLの形式が正しくないか、削除に失敗しました' });
    }
});

// 3. 削除申請API
app.post('/api/delete-request', async (req, res) => {
    try {
        const { url, reason } = req.body;
        if (!url || !reason) {
            return res.status(400).json({ error: '対象URLと申請理由を入力してください' });
        }

        const parsedUrl = new URL(url.trim());
        const filename = path.basename(parsedUrl.pathname);
        const meta = await getMeta(filename);

        if (!meta) {
            return res.status(404).json({ error: 'そのURLのファイルは存在しないか、すでに削除されています' });
        }

        const requests = await getRequests();
        requests.push({
            id: crypto.randomBytes(6).toString('hex'),
            filename: filename,
            url: url.trim(),
            reason: reason.trim(),
            requestedAt: new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })
        });
        await saveRequests(requests);

        res.json({ message: '削除申請を受け付けました。管理者が確認のうえ対応します。' });
    } catch (err) {
        res.status(400).json({ error: 'URLの形式が正しくありません' });
    }
});

// 4. 公開者専用：ログイン認証＆情報取得API
app.post('/api/manage/info', async (req, res) => {
    try {
        const { url, ownerPassword } = req.body;
        const parsedUrl = new URL(url.trim());
        const filename = path.basename(parsedUrl.pathname);
        const meta = await getMeta(filename);

        if (!meta) {
            return res.status(404).json({ error: 'ファイルが見つかりません' });
        }
        if (!meta.ownerPasswordHash) {
            return res.status(403).json({ error: 'このファイルの公開者専用パスワードは無効化されています' });
        }
        if (hashText(ownerPassword.trim()) !== meta.ownerPasswordHash) {
            return res.status(403).json({ error: '公開者専用パスワードが違います' });
        }

        res.json({
            filename: meta.filename,
            originalName: meta.originalName,
            expiresAt: meta.expiresAt
        });
    } catch (err) {
        res.status(400).json({ error: 'URLまたはパスワードを確認してください' });
    }
});

// 5. 公開者専用：ファイル差し替え・期限編集API
app.post('/api/manage/update', upload.single('file'), async (req, res) => {
    try {
        const { url, ownerPassword, expireType, expireDays } = req.body;
        const parsedUrl = new URL(url.trim());
        const filename = path.basename(parsedUrl.pathname);
        const meta = await getMeta(filename);

        if (!meta) return res.status(404).json({ error: 'ファイルが見つかりません' });
        if (!meta.ownerPasswordHash) {
            return res.status(403).json({ error: 'このファイルの公開者専用パスワードは無効化されています' });
        }
        if (hashText(ownerPassword.trim()) !== meta.ownerPasswordHash) {
            return res.status(403).json({ error: 'パスワードが違います' });
        }

        if (expireType === 'days') {
            const days = parseInt(expireDays, 10);
            if (isNaN(days) || days < 1 || days > 120) {
                return res.status(400).json({ error: '公開日数は1〜120日の間で指定してください' });
            }
            meta.expiresAt = Date.now() + days * 24 * 60 * 60 * 1000;
        } else if (expireType === 'unlimited') {
            meta.expiresAt = null;
        }

        if (req.file) {
            const { error } = await supabase.storage
                .from(BUCKET_NAME)
                .upload(filename, req.file.buffer, {
                    contentType: req.file.mimetype,
                    upsert: true
                });
            if (error) throw error;
            meta.originalName = decodeOriginalName(req.file.originalname);
            meta.mimeType = req.file.mimetype;
        }

        await saveMeta(filename, meta);
        res.json({ message: '公開設定・ファイルを更新しました（URLは変わりません）' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: '更新に失敗しました' });
    }
});

// 6. 管理者用API
app.post('/api/admin/requests', async (req, res) => {
    if (req.body.adminPassword !== ADMIN_PASSWORD) {
        return res.status(403).json({ error: '管理者パスワードが違います' });
    }
    const requests = await getRequests();
    res.json({ requests });
});

app.post('/api/admin/action', async (req, res) => {
    const { adminPassword, requestId, action } = req.body;
    if (adminPassword !== ADMIN_PASSWORD) {
        return res.status(403).json({ error: '管理者パスワードが違います' });
    }

    let requests = await getRequests();
    const target = requests.find(r => r.id === requestId);
    if (!target) return res.status(404).json({ error: '申請が見つかりません' });

    if (action === 'approve') {
        await deleteFileAndMeta(target.filename);
    }

    requests = requests.filter(r => r.id !== requestId);
    await saveRequests(requests);
    res.json({ message: action === 'approve' ? 'ファイルを削除し申請を完了しました' : '申請を却下しました' });
});

// 6-2. 管理者用：全ファイル一覧取得API（ハッシュ値付き）
app.post('/api/admin/files', async (req, res) => {
    if (req.body.adminPassword !== ADMIN_PASSWORD) {
        return res.status(403).json({ error: '管理者パスワードが違います' });
    }
    try {
        const rawFiles = await listRootFiles();
        const fileList = await Promise.all(
            rawFiles.map(async (item) => {
                const meta = await getMeta(item.name);
                return {
                    filename: item.name,
                    originalName: meta ? meta.originalName : item.name,
                    size: item.metadata ? item.metadata.size : 0,
                    mimeType: meta ? meta.mimeType : (item.metadata ? item.metadata.mimetype : ''),
                    displayMode: meta ? (meta.displayMode || 'inline') : 'inline',
                    createdAt: meta && meta.createdAt ? meta.createdAt : (item.created_at ? new Date(item.created_at).getTime() : null),
                    expiresAt: meta ? meta.expiresAt : null,
                    hasMeta: Boolean(meta),
                    hasDeleteCode: Boolean(meta && meta.deleteCodeHash),
                    hasOwnerPassword: Boolean(meta && meta.ownerPasswordHash),
                    deleteCodeHash: meta && meta.deleteCodeHash ? meta.deleteCodeHash : null,
                    ownerPasswordHash: meta && meta.ownerPasswordHash ? meta.ownerPasswordHash : null
                };
            })
        );
        res.json({ files: fileList });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ファイル一覧の取得に失敗しました' });
    }
});

// 6-3. 管理者用：ファイル強制削除API
app.post('/api/admin/files/delete', async (req, res) => {
    const { adminPassword, filename } = req.body;
    if (adminPassword !== ADMIN_PASSWORD) {
        return res.status(403).json({ error: '管理者パスワードが違います' });
    }
    if (!filename) {
        return res.status(400).json({ error: 'ファイル名が指定されていません' });
    }
    try {
        const safeName = path.basename(filename);
        await deleteFileAndMeta(safeName);

        let requests = await getRequests();
        const filtered = requests.filter(r => r.filename !== safeName);
        if (filtered.length !== requests.length) {
            await saveRequests(filtered);
        }

        res.json({ message: 'ファイルを完全に削除しました' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'ファイルの削除に失敗しました' });
    }
});

// 6-4. 管理者用：削除コード・公開者専用パスワードの編集／削除（無効化）API
app.post('/api/admin/files/codes', async (req, res) => {
    const { adminPassword, filename, target, mode, newValue } = req.body;
    if (adminPassword !== ADMIN_PASSWORD) {
        return res.status(403).json({ error: '管理者パスワードが違います' });
    }
    if (!filename || !['deleteCode', 'ownerPassword'].includes(target) || !['set', 'clear'].includes(mode)) {
        return res.status(400).json({ error: 'リクエスト内容が正しくありません' });
    }
    try {
        const safeName = path.basename(filename);
        const meta = await getMeta(safeName);
        if (!meta) {
            return res.status(404).json({ error: 'メタデータが見つかりません（古いファイルや手動アップロードファイルの可能性があります）' });
        }

        if (mode === 'set') {
            const trimmed = String(newValue || '').trim();
            if (!trimmed) {
                return res.status(400).json({ error: '新しいコード・パスワードを入力してください' });
            }
            const hashed = hashText(trimmed);
            if (target === 'deleteCode') {
                meta.deleteCodeHash = hashed;
            } else {
                meta.ownerPasswordHash = hashed;
            }
            await saveMeta(safeName, meta);
            return res.json({
                message: target === 'deleteCode'
                    ? '削除コードを更新しました'
                    : '公開者専用パスワードを更新しました'
            });
        } else {
            if (target === 'deleteCode') {
                meta.deleteCodeHash = null;
            } else {
                meta.ownerPasswordHash = null;
            }
            await saveMeta(safeName, meta);
            return res.json({
                message: target === 'deleteCode'
                    ? '削除コードを削除（無効化）しました'
                    : '公開者専用パスワードを削除（無効化）しました'
            });
        }
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'コードの更新に失敗しました' });
    }
});

// 7. 実データ配信（アップロード時に指定された表示/ダウンロード設定に従う）
app.get('/raw/:filename', async (req, res) => {
    try {
        const filename = path.basename(req.params.filename);
        const meta = await getMeta(filename);

        if (!meta) return res.status(404).send('ファイルが見つかりません');
        if (meta.expiresAt && Date.now() > meta.expiresAt) {
            await deleteFileAndMeta(filename);
            return res.status(410).send('このファイルは公開期限が終了したため削除されました');
        }

        const { data, error } = await supabase.storage
            .from(BUCKET_NAME)
            .download(filename);

        if (error || !data) return res.status(404).send('ファイルが見つかりません');

        const arrayBuffer = await data.arrayBuffer();

        if (meta.displayMode === 'download') {
            const encodedName = encodeURIComponent(meta.originalName || filename);
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader(
                'Content-Disposition',
                `attachment; filename="${filename}"; filename*=UTF-8''${encodedName}`
            );
            return res.send(Buffer.from(arrayBuffer));
        }

        const ext = path.extname(filename).toLowerCase();
        let contentType = meta.mimeType || data.type || 'application/octet-stream';

        if (ext === '.html' || ext === '.htm' || contentType.includes('text/html')) {
            contentType = 'text/html; charset=utf-8';
        } else if (ext === '.css') {
            contentType = 'text/css; charset=utf-8';
        } else if (ext === '.js') {
            contentType = 'application/javascript; charset=utf-8';
        } else if (ext === '.svg') {
            contentType = 'image/svg+xml; charset=utf-8';
        } else if (contentType.startsWith('text/') && !contentType.includes('charset')) {
            contentType = `${contentType}; charset=utf-8`;
        }

        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', 'inline');
        res.send(Buffer.from(arrayBuffer));
    } catch (err) {
        res.status(500).send('読み込みエラー');
    }
});

// 8. 共有URLアクセス時の免責画面
app.get('/files/:filename', async (req, res) => {
    const filename = path.basename(req.params.filename);
    const meta = await getMeta(filename);

    if (!meta) {
        return res.status(404).send(`
            <!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>404</title></head>
            <body style="font-family:sans-serif;text-align:center;padding:60px;background:#f8fafc;color:#334155;">
                <h2>ファイルが見つかりません</h2><p>すでに削除されたか、URLが間違っています。</p><a href="/" style="color:#4f46e5;">トップページへ戻る</a>
            </body></html>
        `);
    }

    if (meta.expiresAt && Date.now() > meta.expiresAt) {
        await deleteFileAndMeta(filename);
        return res.status(410).send(`
            <!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>期限切れ</title></head>
            <body style="font-family:sans-serif;text-align:center;padding:60px;background:#f8fafc;color:#334155;">
                <h2>公開期限が終了しました</h2><p>設定された公開日数を過ぎたため、このファイルは自動削除されました。</p><a href="/" style="color:#4f46e5;">トップページへ戻る</a>
            </body></html>
        `);
    }

    const expireText = meta.expiresAt
        ? new Date(meta.expiresAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }) + ' まで公開'
        : '無期限公開';
    const rawUrl = `/raw/${encodeURIComponent(filename)}`;
    const isDownloadOnly = meta.displayMode === 'download';

    const actionDescription = isDownloadOnly
        ? 'このページはユーザーがアップロードしたファイルを配布（ダウンロード専用）します。'
        : 'このページはユーザーがアップロードしたファイルを表示します。';
    const buttonText = isDownloadOnly
        ? '⬇️ 同意してダウンロードする'
        : '同意してページを開く';

    res.send(`
        <!DOCTYPE html>
        <html lang="ja">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>閲覧前のご注意（免責事項）</title>
            <style>
                body {
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                    background: linear-gradient(135deg, #f1f5f9 0%, #e2e8f0 100%);
                    min-height: 100vh; margin: 0; display: flex; align-items: center; justify-content: center; padding: 20px;
                }
                .card {
                    background: #fff; max-width: 480px; width: 100%; padding: 36px 32px;
                    border-radius: 16px; box-shadow: 0 10px 25px rgba(0,0,0,0.08); text-align: center;
                }
                .icon { font-size: 48px; margin-bottom: 12px; }
                h1 { font-size: 20px; color: #0f172a; margin: 0 0 16px; }
                .notice {
                    background: #fffbeb; border: 1px solid #fde68a; color: #92400e;
                    padding: 16px; border-radius: 10px; font-size: 14px; line-height: 1.6; text-align: left; margin-bottom: 20px;
                }
                .meta-info { font-size: 12px; color: #64748b; margin-bottom: 20px; line-height: 1.6; word-break: break-all; }
                .btn-primary {
                    display: block; width: 100%; padding: 14px; background: #4f46e5; color: #fff;
                    text-decoration: none; font-weight: bold; border-radius: 10px; font-size: 15px; box-sizing: border-box;
                }
                .btn-primary:hover { background: #4338ca; }
                .btn-back { display: inline-block; margin-top: 16px; color: #64748b; font-size: 13px; text-decoration: none; }
            </style>
        </head>
        <body>
            <div class="card">
                <div class="icon">⚠️</div>
                <h1>閲覧前のご注意（免責事項）</h1>
                <div class="notice">
                    ${actionDescription}<br><br>
                    <strong>このファイルを開いた・ダウンロードしたことによって生じたトラブル・損害・不具合などについて、当サイト運営者は一切の責任を負いません。</strong><br><br>
                    内容をご確認のうえ、自己責任にてご利用ください。
                </div>
                <div class="meta-info">
                    ファイル名: ${escapeHtml(meta.originalName)}<br>
                    公開形式: ${isDownloadOnly ? 'ダウンロード専用' : 'ブラウザ表示'}<br>
                    有効期限: ${expireText}
                </div>
                <a href="${rawUrl}" class="btn-primary">${buttonText}</a>
                <a href="/" class="btn-back">トップページへ戻る</a>
            </div>
        </body>
        </html>
    `);
});

// ファイルサイズ超過（50MB超え）時のエラーハンドリング
app.use((err, req, res, next) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'ファイルサイズが大きすぎます（最大50MBまで）' });
    }
    next(err);
});

app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
