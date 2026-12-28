-- cosmetic_v2 082 :: 會員自行新增優惠代碼. Applied after 081, as the same local DBA account.
-- A member may type an 優惠代碼 on 我的優惠券 to keep it with their coupons (then pick it at checkout instead of typing
-- it again). It is saved as a member coupon with source 'code' and issue_key code:<coupon>:<member> (once per member),
-- valid until the code's own end; the code's total and per-buyer limits still count when it is used.
-- Grants: unchanged (the site account already has SELECT, INSERT, UPDATE on member_coupons). Every existing value of the
-- enum is kept; existing rows are unchanged.
ALTER TABLE `cosmetic_v2`.`member_coupons`
  MODIFY COLUMN `source` enum('birthday','first_order','manual','referral_welcome','referral_reward','code') NOT NULL;
