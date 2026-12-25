#!/usr/bin/env node
/**
 * 静态校验 banks/*.json 与 index.json 的完整性、结构合法性、版本标签、脏数据与隐私红线
 * 用法：
 *   node scripts/validate_bank.mjs            # 严格校验（CI 使用，发现错误返回退出码 1）
 *   node scripts/validate_bank.mjs --clean    # 自动剔除随机词/开放题等脏条目、净化多余字段并重建 index.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BANKS_DIR = path.join(ROOT, 'banks');
const INDEX_PATH = path.join(ROOT, 'index.json');
const CLEAN_MODE = process.argv.includes('--clean');

// 与主脚本 src/utils.js 保持同步的随机词黑名单（用于拦截开放填空题混入的伪答案）
export const RANDOM_VOCABULARY = new Set([
    'fantastic', 'error', 'whatsoever', 'arouse', 'magnificent', 'remarkable', 'schoolwork', 'ease',
    'devil', 'factor', 'outstanding', 'infinite', 'infinitely', 'accomplish', 'accomplished',
    'mission', 'investigate', 'mysterious', 'analysis', 'peak', 'excellence', 'credit',
    'responsibility', 'amount', 'entertain', 'alternative', 'irregular', 'grant', 'cease',
    'concentration', 'adapt', 'weird', 'profit', 'alter', 'performance', 'echo', 'hallway',
    'await', 'database', 'available', 'indecision', 'ban', 'predict', 'breakthrough', 'fate',
    'host', 'pose', 'instance', 'expert', 'surgery', 'naval', 'aircraft', 'target', 'spoonful',
    'navigation', 'numerous', 'fluent', 'mechanic', 'advertise', 'advertising', 'waken', 'enormous',
    'enormously', 'oversleep', 'survey', 'best-selling', 'filmmaker', 'prosperous', 'involve'
]);

const RANDOM_PHRASES = new Set([
    'Yes, I agree with this point of view.',
    'This is very helpful and interesting.',
    'Yes, it is.',
    'No, it is not.'
]);

const VALID_TYPES = new Set([
    'choice_single', 'choice_multiple',
    'fill_base', 'fill_dialog', 'fill_image', 'fill_word_selection', 'fill_mchoosen',
    'judge_basic', 'judge_advanced',
    'essay_writing', 'essay_translate', 'essay_questions_answers',
    'correction_error',
    'matching_onetoonedrag', 'matching_onetomanydrag', 'matching_dragfillblank',
    'matching_imagedropdown', 'matching_paragraphdropdown'
]);

const PRIVACY_PATTERNS = [
    /elt-user-token/i,
    /eltUserToken/i,
    /eltsUserRefreshToken/i,
    /Bearer\s+[A-Za-z0-9._-]{20,}/,
    /wss?:\/\/cloud\.chivox\.com/i,
    /https?:\/\/[^\s"']+\.(mp3|mp4|wav|m4a)/i
];

// 去除回显数据中自带的多余 answerStatus 字段，保持纯净可提交格式
export function sanitizeStoredAnswer(type, ans) {
    if (!Array.isArray(ans)) return ans;
    if (type === 'correction_error') {
        return ans.map((item) => ({
            idx: item.idx,
            val: (item.val || []).map((v) => ({ error: v.error, right: v.right }))
        }));
    }
    if (type === 'choice_multiple') return ans;
    return ans.map((item) => {
        if (!item || typeof item !== 'object') return item;
        const clean = { idx: item.idx, answer: item.answer };
        return clean;
    });
}

export function validateQuestionEntry(qid, entry) {
    const errors = [];
    const warnings = [];

    if (!/^\d+$/.test(String(qid))) {
        errors.push(`题目 ID 非纯数字: ${qid}`);
    }
    if (!entry || typeof entry !== 'object') {
        errors.push(`题目 ${qid} 条目不是对象`);
        return { errors, warnings, isDirty: true };
    }
    if (!VALID_TYPES.has(entry.type)) {
        errors.push(`题目 ${qid} 题型非法或不支持入库: ${entry.type}`);
        return { errors, warnings, isDirty: true };
    }

    const ans = entry.answer;
    if (ans === undefined || ans === null || ans === '') {
        errors.push(`题目 ${qid} 答案为空`);
        return { errors, warnings, isDirty: true };
    }

    const rawStr = typeof ans === 'string' ? ans : JSON.stringify(ans);
    const isEssayType = entry.type === 'essay_writing' || entry.type === 'essay_translate' || entry.type === 'essay_questions_answers';
    if (isEssayType && /answers?\s+will\s+vary/i.test(rawStr)) {
        errors.push(`题目 ${qid} 包含开放题占位文案 (Answers will vary)`);
        return { errors, warnings, isDirty: true };
    }
    if (/<[a-z][^>]*>/i.test(rawStr)) {
        warnings.push(`题目 ${qid} 答案含疑似 HTML 标签`);
    }

    switch (entry.type) {
        case 'choice_single':
            if (typeof ans !== 'string' || !ans.trim()) {
                errors.push(`题目 ${qid} 单选答案必须为非空选项 idx 字符串`);
            }
            break;

        case 'judge_basic':
            if (ans !== '0' && ans !== '1') {
                errors.push(`题目 ${qid} 基础判断答案必须为 "0" 或 "1"`);
            }
            break;

        case 'choice_multiple':
            if (!Array.isArray(ans) || !ans.length || !ans.every((x) => typeof x === 'string' && x.trim())) {
                errors.push(`题目 ${qid} 多选答案必须为非空选项 idx 数组`);
            }
            break;

        case 'fill_base':
        case 'fill_dialog':
        case 'fill_image':
        case 'fill_word_selection':
        case 'fill_mchoosen': {
            if (!Array.isArray(ans) || !ans.length) {
                errors.push(`题目 ${qid} 填空答案必须为非空数组`);
                break;
            }
            const texts = [];
            for (const item of ans) {
                if (!item || typeof item.idx !== 'string' || !item.idx.trim()) {
                    errors.push(`题目 ${qid} 填空子项缺少 idx`);
                }
                const a = String(item?.answer ?? '').trim();
                if (!a) {
                    errors.push(`题目 ${qid} 填空子项 ${item?.idx || '?'} 答案为空`);
                } else {
                    texts.push(a);
                }
            }
            if (texts.length > 0 && texts.every((t) => RANDOM_VOCABULARY.has(t))) {
                errors.push(`题目 ${qid} 疑似开放题混入脚本随机词: [${texts.join(', ')}]`);
                return { errors, warnings, isDirty: true };
            }
            break;
        }

        case 'judge_advanced':
        case 'matching_imagedropdown':
        case 'matching_paragraphdropdown':
        case 'matching_dragfillblank':
            if (!Array.isArray(ans) || !ans.length || !ans.every((x) => x && x.idx && x.answer !== undefined && x.answer !== '')) {
                errors.push(`题目 ${qid} 结构化映射答案格式无效`);
            }
            break;

        case 'matching_onetoonedrag':
        case 'matching_onetomanydrag':
            if (!Array.isArray(ans) || !ans.length || !ans.every((x) => x && x.idx && Array.isArray(x.answer) && x.answer.length > 0)) {
                errors.push(`题目 ${qid} 拖拽答案格式无效`);
            }
            break;

        case 'correction_error':
            if (!Array.isArray(ans) || !ans.length || !ans.every((x) => x && x.idx && Array.isArray(x.val) && x.val.length > 0)) {
                errors.push(`题目 ${qid} 改错答案格式无效`);
            }
            break;

        case 'essay_writing':
        case 'essay_translate':
        case 'essay_questions_answers': {
            const text = typeof ans === 'object' ? String(ans.answer || '').trim() : '';
            if (!text) {
                errors.push(`题目 ${qid} 主观题参考答案为空`);
            } else if (RANDOM_PHRASES.has(text)) {
                errors.push(`题目 ${qid} 疑似混入脚本随机短语: "${text}"`);
                return { errors, warnings, isDirty: true };
            }
            break;
        }
    }

    return { errors, warnings, isDirty: errors.length > 0 };
}

function main() {
    if (!fs.existsSync(BANKS_DIR)) {
        console.error('❌ 缺少 banks/ 目录');
        process.exit(1);
    }

    const bankFiles = fs.readdirSync(BANKS_DIR).filter((f) => f.endsWith('.json')).sort();
    let totalErrors = 0;
    let totalWarnings = 0;
    const summaryLines = ['# TsingHuaELT QuestionBank 校验报告', ''];
    const actualBooks = {};
    const today = new Date().toISOString().slice(0, 10);

    for (const file of bankFiles) {
        const fullPath = path.join(BANKS_DIR, file);
        const rawText = fs.readFileSync(fullPath, 'utf8');
        const expectedBookId = file.replace(/\.json$/, '');
        const fileErrors = [];
        const fileWarnings = [];

        for (const re of PRIVACY_PATTERNS) {
            if (re.test(rawText)) {
                fileErrors.push(`命中隐私或媒体链接红线正则: ${re}`);
            }
        }

        let data;
        try {
            data = JSON.parse(rawText);
        } catch (err) {
            fileErrors.push(`JSON 解析失败: ${err.message}`);
            totalErrors += fileErrors.length;
            console.error(`❌ ${file}: ${fileErrors.join('; ')}`);
            continue;
        }

        if (data.schemaVersion !== 1) fileErrors.push(`schemaVersion 必须为 1，实际为 ${data.schemaVersion}`);
        if (String(data.bookId || '') !== expectedBookId) {
            fileErrors.push(`文件名 (${expectedBookId}) 与内部 bookId (${data.bookId}) 不一致`);
        }
        const bankVersion = String(data.bankVersion || '').trim();
        if (!/^v\d+\.\d+\.\d+$/.test(bankVersion)) {
            if (!CLEAN_MODE) {
                fileErrors.push(`bankVersion 缺失或格式非法（期望如 v1.0.0），实际为: ${bankVersion || '(空)'}`);
            }
        }
        if (!data.questions || typeof data.questions !== 'object' || Array.isArray(data.questions)) {
            fileErrors.push('questions 必须为非空对象');
            totalErrors += fileErrors.length;
            continue;
        }

        const entries = Object.entries(data.questions);
        if (Number(data.questionCount) !== entries.length) {
            fileErrors.push(`questionCount (${data.questionCount}) 与实际题目数 (${entries.length}) 不一致`);
        }

        const cleanedQuestions = {};
        let removedDirty = 0;
        let verifiedCount = 0;
        let subCount = 0;

        for (const [qid, entry] of entries) {
            const { errors, warnings, isDirty } = validateQuestionEntry(qid, entry);
            fileWarnings.push(...warnings);
            if (isDirty && CLEAN_MODE) {
                removedDirty += 1;
                console.warn(`🧹 [自动清理] ${file} #${qid}: ${errors.join('; ')}`);
                continue;
            }
            fileErrors.push(...errors);
            const sanitizedEntry = CLEAN_MODE
                ? { ...entry, answer: sanitizeStoredAnswer(entry.type, entry.answer) }
                : entry;
            cleanedQuestions[qid] = sanitizedEntry;
            if (sanitizedEntry.verified) verifiedCount += 1;
            if (sanitizedEntry.sub) subCount += 1;
        }

        if (CLEAN_MODE) {
            const sorted = Object.fromEntries(
                Object.entries(cleanedQuestions).sort((a, b) => Number(a[0]) - Number(b[0]))
            );
            const nextData = {
                schemaVersion: 1,
                bookId: expectedBookId,
                bookTitle: data.bookTitle || '',
                questionBankId: Number(data.questionBankId) || 0,
                bankVersion: /^v\d+\.\d+\.\d+$/.test(bankVersion) ? bankVersion : 'v1.0.0',
                updatedAt: today,
                questionCount: Object.keys(sorted).length,
                questions: sorted
            };
            fs.writeFileSync(fullPath, JSON.stringify(nextData, null, 2) + '\n', 'utf8');
            data = nextData;
        }

        const finalCount = Object.keys(data.questions).length;
        const finalVer = data.bankVersion || 'v1.0.0';
        actualBooks[expectedBookId] = {
            bookTitle: data.bookTitle || '',
            questionBankId: Number(data.questionBankId) || 0,
            bankVersion: finalVer,
            questionCount: finalCount,
            verifiedCount,
            updatedAt: data.updatedAt || today
        };

        totalErrors += fileErrors.length;
        totalWarnings += fileWarnings.length;

        const badge = fileErrors.length === 0 ? '✅' : '❌';
        const line = `${badge} \`banks/${file}\` (${finalVer}) — **${data.bookTitle || expectedBookId}**：${finalCount} 题（实证满分 ${verifiedCount} · 主观参考 ${subCount} · 告警 ${fileWarnings.length} · 错误 ${fileErrors.length}）`;
        console.log(line);
        summaryLines.push(`- ${line}`);
        for (const e of fileErrors) {
            console.error(`   ❌ ${e}`);
            summaryLines.push(`  - ❌ ${e}`);
        }
        for (const w of fileWarnings.slice(0, 10)) {
            console.warn(`   ⚠️ ${w}`);
        }
    }

    if (CLEAN_MODE) {
        fs.writeFileSync(
            INDEX_PATH,
            JSON.stringify({ schemaVersion: 1, updatedAt: today, books: actualBooks }, null, 2) + '\n',
            'utf8'
        );
        console.log(`✨ 已同步更新 index.json（共 ${Object.keys(actualBooks).length} 本教程）`);
    } else {
        if (!fs.existsSync(INDEX_PATH)) {
            console.error('❌ 缺少 index.json');
            totalErrors += 1;
        } else {
            try {
                const idx = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
                const idxBooks = idx.books || {};
                for (const [id, meta] of Object.entries(actualBooks)) {
                    if (!idxBooks[id]) {
                        console.error(`❌ index.json 缺少教程 ${id}`);
                        totalErrors += 1;
                    } else {
                        if (Number(idxBooks[id].questionCount) !== meta.questionCount) {
                            console.error(`❌ index.json 中教程 ${id} 题数 (${idxBooks[id].questionCount}) 与 banks/${id}.json (${meta.questionCount}) 不一致`);
                            totalErrors += 1;
                        }
                        if (String(idxBooks[id].bankVersion || '') !== meta.bankVersion) {
                            console.error(`❌ index.json 中教程 ${id} 版本 (${idxBooks[id].bankVersion}) 与 banks/${id}.json (${meta.bankVersion}) 不一致`);
                            totalErrors += 1;
                        }
                    }
                }
                for (const id of Object.keys(idxBooks)) {
                    if (!actualBooks[id]) {
                        console.error(`❌ index.json 包含不存在的教程 ${id}`);
                        totalErrors += 1;
                    }
                }
            } catch (err) {
                console.error(`❌ index.json 解析失败: ${err.message}`);
                totalErrors += 1;
            }
        }
    }

    summaryLines.push('', `总计：**${bankFiles.length}** 本教程，错误 **${totalErrors}**，告警 **${totalWarnings}**。`);
    if (process.env.GITHUB_STEP_SUMMARY) {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryLines.join('\n') + '\n', 'utf8');
    }

    if (totalErrors > 0) {
        console.error(`\n❌ 校验失败：发现 ${totalErrors} 个错误`);
        process.exit(1);
    }
    console.log(`\n✅ 全部校验通过！（共 ${bankFiles.length} 本教程，告警 ${totalWarnings}）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main();
}
