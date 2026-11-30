import { Component, inject } from '@angular/core';
import { CartService } from '../services/cart';
import { RouterLink } from '@angular/router';
import { AuthService } from '../services/auth';
import { DecimalPipe } from '@angular/common';

@Component({
  selector: 'app-cart',
  imports: [RouterLink, DecimalPipe],
  templateUrl: './cart.html',
  styleUrl: './cart.css',
})
export class Cart {
  cartService = inject(CartService);
  private authService = inject(AuthService);

  cartItems = this.cartService.cartItems;
  totalQuantity = this.cartService.totalQuantity;
  totalPrice = this.cartService.totalPrice;
  reload() {
    const user = this.authService.getUser();
    if (user) this.cartService.loadCart(user.id);
  }

  ngOnInit() {
    const user = this.authService.getUser();

    if (user) {
      this.cartService.loadCart(user.id);
    }
  }
  increase(id: number) {
    this.cartService.increaseQuantity(id);
  }

  decrease(id: number) {
    this.cartService.decreaseQuantity(id);
  }

  remove(id: number) {
    this.cartService.removeFromCart(id);
  }
}
