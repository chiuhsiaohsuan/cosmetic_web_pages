import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

/**
 * 會員權益與條款 (083): what members agree to when they register (with 隱私權政策). Its 最後更新日期 is the version the
 * server records (MEMBER_TERMS_VERSION in backend/routes/auth.js): change both together.
 */
@Component({
  selector: 'app-member-terms',
  imports: [RouterLink],
  templateUrl: './member-terms.html',
  styleUrl: '../privacy-policy/privacy-policy.css',
})
export class MemberTerms {}
