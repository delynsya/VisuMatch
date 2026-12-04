UPDATE `Users` u
  SET u.`ever_purchased` = true
  WHERE EXISTS (
    SELECT 1 FROM `PaymentTransaction` t
    WHERE t.`user_id` = u.`user_id`
      AND t.`status` = 'paid'
      AND t.`kind` IN ('purchase', 'renewal')
  );
