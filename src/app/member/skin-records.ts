import { MemberPageHeader } from './member-page-header';
import { DestroyRef } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Component, signal, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterLink } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';
@Component({
  selector: 'app-skin-records',
  imports: [MemberPageHeader, CommonModule, RouterLink],
  templateUrl: './skin-records.html',
  styleUrl: './member.css',
})
export class SkinRecords {
  private destroyRef = inject(DestroyRef);
  private http = inject(HttpClient);
  skinRecords = signal<any[]>([]);
  error = signal('');
  loading = signal(true);
  ngOnInit() {
    this.http
      .get<any[]>(environment.apiUrl + '/skin-analysis', { withCredentials: true })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (r) => {
          this.skinRecords.set(r);
          this.loading.set(false);
        },
        error: () => {
          this.error.set('肌膚紀錄讀取失敗，請稍後重新開啟此頁。');
          this.loading.set(false);
        },
      });
  }
  getAgeText(value: string): string {
    const map: Record<string, string> = {
      A: '25 歲以下',

      B: '26–35 歲',

      C: '36–45 歲',

      D: '46 歲以上',
    };

    return map[value] ?? value;
  }

  getFeelText(value: string): string {
    const map: Record<string, string> = {
      A: '無特別不適感',

      B: 'T 字部位出油',

      C: '容易緊繃乾燥',

      D: '全臉容易出油',

      E: '容易泛紅或刺癢',
    };

    return map[value] ?? value;
  }

  getProblemText(value: string): string {
    const map: Record<string, string> = {
      A: '乾燥缺水 / 粗糙',

      B: '出油 / 毛孔明顯',

      C: '暗沉 / 膚色不均',

      D: '細紋 / 彈性下降',

      E: '敏感泛紅 / 不穩定',
    };

    return map[value] ?? value;
  }

  getRoutineText(value: string): string {
    const map: Record<string, string> = {
      A: '卸妝產品',

      B: '化妝水',

      C: '乳霜',

      D: '防曬產品',

      E: '潔顏產品',

      F: '乳液',

      G: '面膜',

      H: '精華液',
    };

    return map[value] ?? value;
  }
}
