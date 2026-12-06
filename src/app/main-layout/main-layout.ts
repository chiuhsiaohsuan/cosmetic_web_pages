import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { Navbar } from '../navbar/navbar';
import { Footer } from '../footer/footer';
import { PromotionBar, PromotionSide } from '../shared/promotion-announcements';


@Component({

selector:'app-main-layout',

imports:[
  RouterOutlet,
  Navbar,
  Footer,
  PromotionBar,
  PromotionSide
],

templateUrl:'./main-layout.html',
styleUrl: './main-layout.css'

})
export class MainLayout {


}