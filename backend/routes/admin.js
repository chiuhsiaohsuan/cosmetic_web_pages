const express = require('express');
const router = express.Router();

const db = require('../db');
const verifyToken = require("../middleware/verifyToken");
const verifyAdmin = require("../middleware/verifyAdmin");

// 取得所有會員
router.get('/users',verifyToken, verifyAdmin, async (req, res)=>{

    try {

        const list = (consent, tiers = false, numbers = false, survey = false) => db.promise().query(
            `
            SELECT 
                id,
                name,
                email,
                phone,
                DATE_FORMAT(birthday,'%Y-%m-%d') AS birthday,
                role,
                status${consent ? `,
                DATE_FORMAT(terms_accepted_at,'%Y-%m-%dT%H:%i:%sZ') AS termsAcceptedAt,
                terms_version AS termsVersion` : ''}${tiers ? `,
                tier,
                DATE_FORMAT(tier_until,'%Y-%m-%dT%H:%i:%sZ') AS tierUntil` : ''}${numbers ? `,
                member_no AS memberNo` : ''}${survey ? `,
                occupation,
                signup_source AS signupSource,
                signup_source_note AS signupSourceNote` : ''}
            FROM users WHERE is_deleted = 0 AND role <> 'guest'
            `
        );
        // 註冊同意 (083): when and which 會員權益與條款 a member agreed to (UTC); 會員等級 (084): tier and when it is next reviewed; 顯示用會員號 (085); 註冊問卷 職業 / 得知管道 (086).
        // A database without 086 / 085 / 084 / 083 lists without those columns.
        const missing = (e) => e.code === 'ER_BAD_FIELD_ERROR';
        const [rows] = await list(true, true, true, true)
            .catch((e) => (missing(e) ? list(true, true, true) : Promise.reject(e)))
            .catch((e) => (missing(e) ? list(true, true) : Promise.reject(e)))
            .catch((e) => (missing(e) ? list(true) : Promise.reject(e)))
            .catch((e) => (missing(e) ? list(false) : Promise.reject(e)));

        res.json(rows);

    } catch(error){

        console.log(error);

        res.status(500).json({
            message:'取得會員失敗'
        });

    }

});
// 修改會員狀態
router.put('/users/:id/status',verifyToken, verifyAdmin,(req,res)=>{

    const id = req.params.id;

    const {status} = req.body;


    const sql = `
        UPDATE users
        SET status=?
        WHERE id=?
    `;


    db.query(
        sql,
        [
            status,
            id
        ],
        (err,result)=>{

            if(err){

                console.log(err);

                return res.status(500).json({
                    message:'修改狀態失敗'
                });

            }


            res.json({
                message:'狀態更新成功'
            });

        }
    );


});

module.exports = router;
