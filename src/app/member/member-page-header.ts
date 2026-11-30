import { Component, input } from '@angular/core';
@Component({selector:'app-member-page-header',template:`<header class="member-page-header"><div><p class="member-eyebrow">{{eyebrow()}}</p><h1>{{title()}}</h1><p class="member-page-description">{{description()}}</p></div><div class="member-page-actions"><ng-content /></div></header>`})
export class MemberPageHeader {title=input.required<string>();description=input('');eyebrow=input('MEMBER / PERSONAL CARE');}
