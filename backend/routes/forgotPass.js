const express = require('express');
const router = express.Router();

const crypto = require('crypto');
const bcrypt = require('bcrypt');

const db = require('../db');
const transporter = require('../middleware/mailer');
const resetPolicy = require('../services/password-reset-token');
const report = phase => console.error({event:'password_reset_failed',phase});

router.post('/forgot-password', (req, res) => {

    const email = require('../services/email-policy').normalizeEmail(req.body?.email);

    if (!email) {
        return res.status(400).json({
            message: '請輸入 Email'
        });
    }

    const sql = require('../middleware/verifyToken').securityEnabled()
        ? "SELECT id, email FROM users WHERE email_canonical = ? AND status='active' AND is_deleted=0"
        : "SELECT id, email FROM users WHERE email = ? AND status='active' AND is_deleted=0";

    db.query(sql, [email], (err, result) => {

        if (err) {
            report('lookup');

            return res.status(500).json({
                message: '伺服器錯誤'
            });
        }

        if (result.length === 0) {
            return res.status(200).json({
                accepted:true,message: resetPolicy.acceptedMessage
            });
        }

        const userId = result[0].id;
        const resetToken = crypto.randomBytes(32).toString('hex');
        // u1 marks both a hashed bearer token and an explicitly UTC deadline.
        const storedToken = resetPolicy.storedToken(resetToken);
        const expiry = new Date(Date.now() + 15 * 60 * 1000).toISOString().slice(0,23).replace('T',' ');

        const updateSql = `
            UPDATE users
            SET reset_token = ?,
                reset_token_expiry = ?
            WHERE id = ? AND email = ? AND status='active' AND is_deleted=0
        `;

        db.query(
            updateSql,
            [storedToken, expiry, userId, result[0].email],
            (err, updated) => {

                if (err) {
                    report('issue');

                    return res.status(500).json({
                        message: '伺服器錯誤'
                    });
                }

                if(updated.affectedRows!==1)return res.json({accepted:true,message:resetPolicy.acceptedMessage});
                const resetUrl =
                    `${process.env.FRONTEND_URL}/reset-password?token=${resetToken}`;

                const mailOptions = {
                        from: `"${process.env.MAIL_FROM_NAME}"<${process.env.MAIL_FROM}>`,
                        to: email,
                        subject: '【承檍股份有限公司】重設您的密碼',

                        text: `
                    您好：

                    我們收到您的密碼重設申請。

                    請點擊以下連結重新設定密碼：
                    ${resetUrl}

                    此連結將於 15 分鐘後失效。

                    如果您沒有提出密碼重設申請，請忽略此封郵件。

                    承檍股份有限公司
                        `,

                        html: `
                            <div style="
                                font-family: Arial, sans-serif;
                                line-height: 1.8;
                                max-width: 600px;
                                margin: auto;
                            ">

                                <h2>重設您的密碼</h2>

                                <p>您好：</p>

                                <p>
                                    我們收到您的密碼重設申請。
                                </p>

                                <p>
                                    請點擊下方按鈕重新設定密碼：
                                </p>

                                <p>
                                    <a
                                        href="${resetUrl}"
                                        style="
                                            display: inline-block;
                                            padding: 12px 24px;
                                            background-color: #333;
                                            color: white;
                                            text-decoration: none;
                                            border-radius: 6px;
                                        "
                                    >
                                        重設密碼
                                    </a>
                                </p>

                                <p>
                                    此連結將於 <strong>15 分鐘</strong>後失效。
                                </p>

                                <p>
                                    如果您沒有提出密碼重設申請，
                                    請忽略此封郵件。
                                </p>

                                <hr>

                                <p style="color: #888; font-size: 12px;">
                                    承檍股份有限公司
                                </p>

                            </div>
                        `
                    };

                try { transporter.sendMail(
                    mailOptions,
                    (error, info) => {

                        if (error) {
                            report('mail');
                            return res.json({accepted:true,message:resetPolicy.acceptedMessage});
                        }

                        return res.json({
                            accepted:true,message: resetPolicy.acceptedMessage
                        });

                    }
                ); } catch { report('mail');return res.json({accepted:true,message:resetPolicy.acceptedMessage}); }

            }
        );

    });

});


router.post('/reset-password', (req, res) => {

    const { token, newPassword } = req.body || {};

    if (!resetPolicy.validToken(token) || !resetPolicy.validPassword(newPassword)) {
        return res.status(400).json({
            message: '連結格式不正確，或新密碼未符合至少 8 碼、最多 72 UTF-8 bytes 的限制'
        });
    }

    const sql = `
        SELECT id, reset_token
        FROM users
        WHERE ((reset_token = ? AND reset_token_expiry > UTC_TIMESTAMP(3))
          OR (reset_token = ? AND reset_token_expiry > NOW()))
          AND status='active' AND is_deleted=0
    `;

    const currentToken=resetPolicy.storedToken(token);
    db.query(sql, [currentToken,token], (err, result) => {

        if (err) {
            report('verify');

            return res.status(500).json({
                message: '伺服器錯誤'
            });
        }

        if (result.length === 0) {
            return res.status(400).json({
                message: '重設密碼連結無效或已過期'
            });
        }

        const userId = result[0].id;
        const selectedToken=result[0].reset_token;
        if(selectedToken!==currentToken&&selectedToken!==token)return res.status(503).json({code:'RESET_UNCONFIRMED',message:'重設資料尚未確認，請停止操作'});
        const expiryClock=selectedToken===currentToken?'UTC_TIMESTAMP(3)':'NOW()';

        bcrypt.hash(newPassword, 10, (err, hashedPassword) => {

            if (err) {
                report('hash');

                return res.status(500).json({
                    message: '密碼加密失敗'
                });
            }

            const updateSql = `
                UPDATE users
                SET password = ?,
                    reset_token = NULL,
                    reset_token_expiry = NULL
                    ${require('../middleware/verifyToken').securityEnabled() ? ', auth_version = auth_version + 1' : ''}
                WHERE id = ? AND reset_token = ? AND reset_token_expiry > ${expiryClock}
                  AND status='active' AND is_deleted=0
            `;

            db.query(
                updateSql,
                [hashedPassword, userId, selectedToken],
                (err, result) => {

                    if (err) {
                        report('consume');

                        return res.status(503).json({
                            code:'RESET_OUTCOME_UNKNOWN',message: '密碼更新結果尚未確認，請停止送出並先核對登入狀態'
                        });
                    }

                    if(result.affectedRows!==1)return res.status(400).json({message:'重設密碼連結已失效，請重新申請'});
                    return res.json({
                        success:true,
                        message: '密碼重設成功，請重新登入。'
                    });

                }
            );

        });

    });

});


module.exports = router;
