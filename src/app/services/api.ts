import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../enviroments/enviroment';

@Injectable({
  providedIn: 'root'
})
export class ApiService {

  private apiUrl = environment.apiUrl;

  constructor(private http: HttpClient) {}

  login(email: string, password: string, rememberMe: boolean, otp?: string) {
    return this.http.post(
      `${this.apiUrl}/login`,
      {
        email,
        password,
        rememberMe,
        ...(otp ? { otp } : {}),
      },
      {
        withCredentials: true
      }
    );
  }
    // 取得目前登入的使用者
    getMe() {
        return this.http.get(
        `${this.apiUrl}/me`,
        {
            withCredentials: true
        }
        );
    }
    logout() {
    return this.http.post(
        `${this.apiUrl}/logout`,
        {},
            {
                withCredentials: true
            }
        );
    }
  forgotPassword(email: string) {
      return this.http.post(`${this.apiUrl}/forgot-password`, {
          email
      });
  }
  register(
      name:string,
      birthday:string,
      password:string,
      phone:string,
      email:string,
      referralCode?:string,
      acceptTerms = false
      ){

      return this.http.post(
          `${this.apiUrl}/register`,
          {
          name,
          birthday,
          password,
          phone,
          email,
          ...(referralCode ? { referralCode } : {}),
          // 會員權益與條款＋隱私權政策 (083): the server refuses a registration without it.
          acceptTerms
          }
      );
    }
    sendVerificationCode(email: string) {
        return this.http.post(
            `${this.apiUrl}/send-verification-code`,
            { email }
        );
    }

    verifyEmail(email: string, code: string) {
        return this.http.post(
            `${this.apiUrl}/verify-email`,
            {
            email,
            code
            }
        );
    }
}